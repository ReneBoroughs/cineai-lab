// CineAI Lab DIRECTOR Preview API.
// Requires a Vercel Preview deployment and a private Neon branch (never production).
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Client } from '@neondatabase/serverless';
import { S3Client, HeadObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const BUCKET = 'cineai-director-private';
const CODE = 'TMP';
const STANDARD = 'CINEAI_IMAGE_V1';
const MAX_BYTES = 15 * 1024 * 1024;
const EXPECTED_WIDTH = 3840;
const EXPECTED_HEIGHT = 2160;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const SHA = /^[a-f0-9]{64}$/i;
const KEY = /^director\/tmp\/[0-9a-f-]{36}\.png$/;
const LIMIT = 12_000;
const text = (value, max = 80) => typeof value === 'string' ? value.trim().slice(0, max + 1) : '';
const configNames = [
  'DIRECTOR_DATABASE_URL', 'DIRECTOR_ACCESS_TOKEN', 'DIRECTOR_STORAGE_ENDPOINT',
  'DIRECTOR_STORAGE_REGION', 'DIRECTOR_STORAGE_ACCESS_KEY_ID',
  'DIRECTOR_STORAGE_SECRET_ACCESS_KEY'
];
const respond = (res, code, body) => res.status(code).json(body);
const s3client = () => new S3Client({
  region: process.env.DIRECTOR_STORAGE_REGION,
  endpoint: process.env.DIRECTOR_STORAGE_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.DIRECTOR_STORAGE_ACCESS_KEY_ID,
    secretAccessKey: process.env.DIRECTOR_STORAGE_SECRET_ACCESS_KEY,
  },
});
const safeToken = (received, expected) => {
  if (!received || !expected || expected.length < 32) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};
const privateKey = uri => {
  if (typeof uri !== 'string' || !uri.startsWith('neon://' + BUCKET + '/')) return null;
  const key = uri.slice(('neon://' + BUCKET + '/').length);
  return KEY.test(key) ? key : null;
};
function validateNewAsset(input) {
  if (!input || input.kind !== 'new' || !KEY.test(input.key ?? '')) throw new Error('Clé d’image non reconnue');
  if (input.mime_type !== 'image/png' || !SHA.test(input.sha256 ?? '')) throw new Error('Métadonnées d’image incorrectes');
  if (!Number.isInteger(input.size) || input.size < 1 || input.size > MAX_BYTES) throw new Error('Taille d’image incorrecte');
  if (input.width !== EXPECTED_WIDTH || input.height !== EXPECTED_HEIGHT) throw new Error('Format CINEAI_IMAGE_V1 requis');
  if (!text(input.name, 180) || text(input.name, 180).length > 180) throw new Error('Nom d’image incorrect');
  return input;
}
async function checkImage(s3, image) {
  const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: image.key }));
  if (Number(head.ContentLength) !== image.size || head.ContentType !== 'image/png' ||
      (head.Metadata?.sha256 || '').toLowerCase() !== image.sha256.toLowerCase()) {
    throw new Error('L’image stockée ne correspond pas au transfert attendu');
  }
  // Inspect the PNG signature and its IHDR dimensions rather than trusting browser-sent dimensions.
  const part = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: image.key, Range: 'bytes=0-23' }));
  const bytes = Buffer.from(await part.Body.transformToByteArray());
  if (bytes.length < 24 ||
      !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== EXPECTED_WIDTH ||
      bytes.readUInt32BE(20) !== EXPECTED_HEIGHT) {
    throw new Error('Fichier PNG ou dimensions non conformes');
  }
}
async function resolveAsset(db, s3, projectId, image, slot) {
  if (!image) {
    if (slot === 'start') throw new Error('Image de départ obligatoire');
    return null;
  }
  if (image.kind === 'existing' && UUID.test(image.asset_id ?? '')) {
    const found = await db.query(
      'SELECT id,uri FROM cineai.assets WHERE id=$1 AND project_id=$2 AND asset_kind=$3 AND status IN ($4,$5)',
      [image.asset_id, projectId, 'anchor_image', 'available', 'approved']
    );
    if (found.rowCount !== 1 || !privateKey(found.rows[0].uri)) throw new Error('Référence d’image non autorisée');
    return found.rows[0].id;
  }
  const asset = validateNewAsset(image);
  await checkImage(s3, asset);
  const uri = 'neon://' + BUCKET + '/' + asset.key;
  const code = 'DIMG_' + randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase();
  const added = await db.query(
    'INSERT INTO cineai.assets (project_id,asset_code,asset_kind,title,storage_provider,uri,mime_type,sha256_hex,metadata,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id',
    [projectId, code, 'anchor_image', text(asset.name,180), 's3', uri, 'image/png', asset.sha256,
      JSON.stringify({source:'DIRECTOR',image_standard_code:STANDARD,width_px:EXPECTED_WIDTH,height_px:EXPECTED_HEIGHT,size_bytes:asset.size}), 'available']
  );
  const id = added.rows[0].id;
  await db.query(
    'INSERT INTO cineai.asset_locations(project_id,asset_id,storage_type,location_role,bucket_name,object_key,uri,size_bytes,sha256_hex,is_primary,is_available) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,true)',
    [projectId,id,'neon_object','master',BUCKET,asset.key,uri,asset.size,asset.sha256]
  );
  return id;
}
async function readDraft(db,s3,projectId,shotCode) {
  const r = await db.query(
    'SELECT d.id,d.shot_code,d.duration_ms,d.movement,d.preserve_text,d.adapter_key,d.status,d.revision_number,d.updated_at,d.start_asset_id,d.end_asset_id,sa.title AS start_name,sa.uri AS start_uri,ea.title AS end_name,ea.uri AS end_uri FROM cineai.director_drafts d JOIN cineai.assets sa ON (sa.id=d.start_asset_id AND sa.project_id=d.project_id) LEFT JOIN cineai.assets ea ON (ea.id=d.end_asset_id AND ea.project_id=d.project_id) WHERE d.project_id=$1 AND d.shot_code=$2',
    [projectId,shotCode]
  );
  if (!r.rowCount) return null;
  const row = r.rows[0];
  const signedAsset = async (id,name,uri) => {
    const key = privateKey(uri);
    if (!key) throw Error('Image non disponible dans le stockage privé');
    return {
      asset_id:id, filename:name,
      url:await getSignedUrl(s3,new GetObjectCommand({Bucket:BUCKET,Key:key}),{expiresIn:120}),
    };
  };
  return {
    id:row.id,shot_code:row.shot_code,duration_ms:row.duration_ms,movement:row.movement,
    preserve_text:row.preserve_text,adapter_key:row.adapter_key,status:row.status,
    revision_number:row.revision_number,updated_at:row.updated_at,
    start:await signedAsset(row.start_asset_id,row.start_name,row.start_uri),
    end:row.end_asset_id ? await signedAsset(row.end_asset_id,row.end_name,row.end_uri) : null,
  };
}
async function handler(req,res) {
  res.setHeader('Cache-Control','no-store, private');
  res.setHeader('X-Content-Type-Options','nosniff');
  if (!['GET','POST'].includes(req.method)) return respond(res,405,{error:'Méthode refusée'});
  if (process.env.VERCEL_ENV === 'production') return respond(res,403,{error:'DIRECTOR accessible uniquement en Preview'});
  if (configNames.some(n=>!process.env[n])) return respond(res,503,{error:'Configuration Preview incomplète'});
  const origin=req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return respond(res,403,{error:'Origine refusée'});
    } catch { return respond(res,403,{error:'Origine invalide'}); }
  }
  const token=(req.headers.authorization||'').replace(/^Bearer /i,'');
  if (!safeToken(token,process.env.DIRECTOR_ACCESS_TOKEN)) return respond(res,401,{error:'Accès réservé à DIRECTOR'});
  if (req.method==='POST' && Number(req.headers['content-length']||0)>100000)
    return respond(res,413,{error:'Corps de requête trop volumineux'});
  const s3=s3client();
  const db=new Client({connectionString:process.env.DIRECTOR_DATABASE_URL});
  try {
    await db.connect();
    const p=await db.query('SELECT id,title,project_code FROM cineai.projects WHERE project_code=$1',[CODE]);
    if (p.rowCount !== 1) return respond(res,503,{error:'Projet TMP absent de la branche Preview'});
    const project=p.rows[0];
    const op=String(req.query.op||'config');
    if(req.method==='GET' && op==='config'){
      const standard=await db.query('SELECT standard_code,version,width_px,height_px,master_format,frame_rate_num,frame_rate_den FROM cineai.image_standards WHERE standard_code=$1',[STANDARD]);
      const drafts=await db.query('SELECT shot_code,status,revision_number,updated_at FROM cineai.director_drafts WHERE project_id=$1 ORDER BY updated_at DESC LIMIT 40',[project.id]);
      return respond(res,200,{project,standard:standard.rows[0]||null,drafts:drafts.rows,storage:'private',environment:'preview'});
    }
    if(req.method==='GET' && op==='draft'){
      const code=text(req.query.shot,80);
      if(!code||code.length>80) return respond(res,400,{error:'Code de plan invalide'});
      const draft=await readDraft(db,s3,project.id,code);
      return draft ? respond(res,200,{draft}) : respond(res,404,{error:'Plan absent'});
    }
    if(req.method==='POST' && op==='presign'){
      const body=req.body||{};
      const asset=validateNewAsset({
        ...body,kind:'new',key:'director/tmp/'+randomUUID()+'.png',
      });
      const url=await getSignedUrl(s3,new PutObjectCommand({
        Bucket:BUCKET,Key:asset.key,ContentType:'image/png',Metadata:{sha256:asset.sha256}
      }),{expiresIn:300});
      return respond(res,200,{key:asset.key,url,headers:{'Content-Type':'image/png'},expires_in_seconds:300});
    }
    if(req.method==='POST' && op==='save'){
      const b=req.body||{};
      const shot_code=text(b.shot_code,80);
      if(!shot_code||shot_code.length>80) return respond(res,400,{error:'Code de plan requis (80 caractères maximum)'});
      if(!Number.isInteger(b.duration_ms)||b.duration_ms<1000||b.duration_ms>60000) return respond(res,400,{error:'Durée hors limites'});
      if(typeof b.movement!=='string'||b.movement.length>LIMIT||typeof b.preserve_text!=='string'||b.preserve_text.length>LIMIT) return respond(res,400,{error:'Texte trop long'});
      if(!['unassigned','fal','runway','comfyui'].includes(b.adapter_key)) return respond(res,400,{error:'Adaptateur non reconnu'});
      if (!Number.isInteger(b.expected_revision) || b.expected_revision < 0) return respond(res,400,{error:'Numéro de révision invalide'});
      const std=await db.query('SELECT id FROM cineai.image_standards WHERE standard_code=$1 AND width_px=3840 AND height_px=2160 AND master_format=$2',[STANDARD,'PNG']);
      if(!std.rowCount) return respond(res,503,{error:'Standard d’image CINEAI absent'});
      await db.query('BEGIN');
      try{
        const previous=await db.query(
          'SELECT revision_number FROM cineai.director_drafts WHERE project_id=$1 AND shot_code=$2 FOR UPDATE',
          [project.id,shot_code]
        );
        if ((previous.rowCount && previous.rows[0].revision_number!==b.expected_revision) ||
            (!previous.rowCount && b.expected_revision!==0)) {
          await db.query('ROLLBACK');
          return respond(res,409,{error:'Révision modifiée : rechargez le plan depuis Neon avant de l’enregistrer.'});
        }
        const startId=await resolveAsset(db,s3,project.id,b.start,'start');
        const endId=await resolveAsset(db,s3,project.id,b.end,'end');
        const saved=await db.query(
          "INSERT INTO cineai.director_drafts(project_id,shot_code,image_standard_id,duration_ms,movement,preserve_text,adapter_key,start_asset_id,end_asset_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(project_id,shot_code) DO UPDATE SET image_standard_id=EXCLUDED.image_standard_id,duration_ms=EXCLUDED.duration_ms,movement=EXCLUDED.movement,preserve_text=EXCLUDED.preserve_text,adapter_key=EXCLUDED.adapter_key,start_asset_id=EXCLUDED.start_asset_id,end_asset_id=EXCLUDED.end_asset_id,revision_number=cineai.director_drafts.revision_number+1,updated_at=now() WHERE cineai.director_drafts.revision_number=$10 AND $10>0 RETURNING id,shot_code,revision_number,updated_at",
          [project.id,shot_code,std.rows[0].id,b.duration_ms,b.movement,b.preserve_text,b.adapter_key,startId,endId,b.expected_revision]
        );
        if (!saved.rowCount) {
          await db.query('ROLLBACK');
          return respond(res,409,{error:'Ce plan vient d’être modifié. Rechargez-le avant d’enregistrer.'});
        }
        await db.query('COMMIT');
        return respond(res,200,{saved:saved.rows[0]});
      }catch(err){await db.query('ROLLBACK');throw err}
    }
    return respond(res,404,{error:'Action inconnue'});
  }catch(err){
    // No internal SQL errors, credentials, stack traces or private keys in browser responses.
    console.error('DIRECTOR Preview API error:',err?.name||'error');
    return respond(res,500,{error:'Erreur serveur. Vérifier la connexion Preview, le stockage et le schéma Neon.'});
  }finally{await db.end().catch(()=>{})}
}


// Vercel's standalone Node.js Functions use the standard Request/Response API.
export default {
  async fetch(request) {
    const url = new URL(request.url);
    let body;
    if (request.method === 'POST') {
      try { body = await request.json(); } catch {
        return new Response(JSON.stringify({error:'JSON invalide'}), {
          status:400,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}
        });
      }
    }
    const outgoing = new Headers({'Content-Type':'application/json; charset=utf-8'});
    const response = {
      setHeader(name,value) { outgoing.set(name,value); },
      status(statusCode) {
        return {
          json(data) {
            return new Response(JSON.stringify(data),{status:statusCode,headers:outgoing});
          },
        };
      },
    };
    return handler({
      method:request.method,
      headers:Object.fromEntries(request.headers.entries()),
      query:Object.fromEntries(url.searchParams),
      body,
    },response);
  },
};
