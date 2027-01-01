// CineAI Lab DIRECTOR ↔ Neon (Preview only). Loaded by public/director.html.
(() => {
  'use strict';
  const director = window.CineAIDirector;
  if (!director) return;
  let accessToken = '';
  let currentRevision = 0;
  let connected = false;
  const panel = document.createElement('section');
  panel.className = 'panel full';
  panel.innerHTML = [
    '<h2>04 · Bibliothèque DIRECTOR / Neon</h2>',
    '<p class="muted">Connexion réservée aux essais. Les images sont transférées dans un espace privé Neon ; les plans sont enregistrés dans PostgreSQL sur une branche de développement.</p>',
    '<div class="controls"><label class="field">Clé d’accès Preview<input id="neonToken" type="password" autocomplete="off" placeholder="Jeton d’accès au studio"></label>',
    '<label class="field">Plan enregistré<select id="neonDrafts"><option value="">Choisir un plan</option></select></label></div>',
    '<div class="buttons"><button id="neonConnect">Connecter Neon</button><button class="primary" id="neonSave" disabled>Enregistrer dans Neon</button><button id="neonLoad" disabled>Ouvrir le plan</button></div>',
    '<div id="neonNotice" role="status" class="status">Mode local. Les données ne quittent pas votre ordinateur tant que vous n’enregistrez pas un plan dans Neon.</div>',
    '<p class="hint">Standard CINEAI_IMAGE_V1 : PNG · 3840 × 2160 · 16:9 · 30 images/seconde. Les images d’autres formats restent utilisables pour un brouillon local, mais ne peuvent pas être enregistrées comme images maîtresses.</p>',
  ].join('');
  document.querySelector('.layout').appendChild(panel);
  const el = id => document.getElementById(id);
  const notice = message => { el('neonNotice').textContent = message; };
  const setBusy = (busy) => {
    el('neonConnect').disabled = busy;
    el('neonSave').disabled = busy || !connected;
    el('neonLoad').disabled = busy || !connected;
  };
  async function api(op, method = 'GET', body = undefined, query = {}) {
    const url = new URL('/api/director', location.origin);
    url.searchParams.set('op', op);
    for (const [k,v] of Object.entries(query)) url.searchParams.set(k, v);
    const r = await fetch(url, {
      method,
      headers: { Authorization: 'Bearer ' + accessToken, ...(body ? {'Content-Type':'application/json'} : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    let payload;
    try { payload = await r.json(); } catch { throw Error('Réponse API illisible (' + r.status + ')'); }
    if (!r.ok) throw Error(payload.error || 'Erreur HTTP ' + r.status);
    return payload;
  }
  async function refresh() {
    const { project, standard, drafts, environment } = await api('config');
    if (environment !== 'preview' || standard?.standard_code !== 'CINEAI_IMAGE_V1') throw Error('Environnement ou standard invalide');
    const select = el('neonDrafts');
    select.replaceChildren(new Option('Choisir un plan enregistré',''));
    for (const d of drafts) select.add(new Option(d.shot_code + ' · rév. ' + d.revision_number, d.shot_code));
    notice('Connecté à ' + project.title + ' · Neon Preview · ' + drafts.length + ' plan(s) · stockage privé.');
  }
  el('neonConnect').addEventListener('click', async () => {
    accessToken = el('neonToken').value.trim();
    if (!accessToken) return notice('Saisir une clé d’accès Preview.');
    setBusy(true);
    try {
      await refresh();
      connected = true;
      el('neonToken').value = '';
    } catch (e) {
      connected = false;
      notice('Connexion impossible : ' + e.message);
    } finally { setBusy(false); }
  });
  const imageDimensions = async blob => {
    const bmp = await createImageBitmap(blob);
    const size = { width:bmp.width, height:bmp.height };
    bmp.close();
    return size;
  };
  async function sendAsset(asset) {
    if (!asset) return null;
    if (asset.asset_id) return {kind:'existing', asset_id:asset.asset_id};
    if (asset.mime !== 'image/png') throw Error('Image non conforme : seule une image maîtresse PNG peut être enregistrée dans Neon');
    const blob = await fetch(asset.data).then(r => r.blob());
    const {width,height} = await imageDimensions(blob);
    if (width !== 3840 || height !== 2160) throw Error('Image ' + asset.name + ' : ' + width + '×' + height + '. Format requis : 3840×2160.');
    const sha256 = asset.sha256 || [...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const meta={name:asset.name,mime_type:'image/png',size:blob.size,sha256,width,height};
    const signed=await api('presign','POST',meta);
    const uploaded=await fetch(signed.url,{method:'PUT',body:blob,headers:signed.headers});
    if(!uploaded.ok) throw Error('Erreur de transfert vers le stockage Neon ('+uploaded.status+')');
    return {kind:'new',key:signed.key,...meta};
  }
  async function fromUrl(entry) {
    if (!entry) return null;
    const r = await fetch(entry.url);
    if(!r.ok) throw Error('Lecture impossible de l’image privée ('+r.status+')');
    const blob=await r.blob();
    const data=await new Promise((resolve,reject) => {
      const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);
    });
    return {asset_id:entry.asset_id,name:entry.filename,mime:'image/png',size:blob.size,data,sha256:null};
  }
  async function openDraft(code) {
    const result = await api('draft','GET',undefined,{shot:code});
    const {draft}=result;
    const [start,end]=await Promise.all([fromUrl(draft.start),fromUrl(draft.end)]);
    director.restore({
      project:'The Missing Piece',shot_code:draft.shot_code,
      duration_ms:draft.duration_ms,movement:draft.movement,
      preserve_text:draft.preserve_text,adapter_key:draft.adapter_key,
      start,end,
    });
    currentRevision=draft.revision_number;
    notice('Plan ' + code + ' ouvert depuis Neon · révision ' + currentRevision);
  }
  el('neonLoad').addEventListener('click',async () => {
    if(!connected) return;
    const code=el('neonDrafts').value;
    if(!code) return notice('Choisissez un plan enregistré.');
    setBusy(true);
    try { await openDraft(code); } catch (e) { notice('Ouverture impossible : '+e.message); } finally {setBusy(false);}
  });
  el('neonSave').addEventListener('click',async () => {
    if(!connected) return;
    const snap=director.snapshot();
    if(!snap.shot_code) return notice('Saisissez un numéro de plan avant l’enregistrement.');
    setBusy(true);
    try {
      notice('Transfert de l’image de départ…');
      const start=await sendAsset(snap.start);
      if(!start) throw Error('Image de départ obligatoire');
      notice('Transfert de l’image d’arrivée…');
      const end=await sendAsset(snap.end);
      notice('Enregistrement des images et des instructions dans Neon…');
      const result=await api('save','POST',{
        shot_code:snap.shot_code, duration_ms:snap.duration_ms, movement:snap.movement,
        preserve_text:snap.preserve_text,adapter_key:snap.adapter_key,
        start,end, expected_revision:currentRevision
      });
      currentRevision=result.saved.revision_number;
      await refresh();
      el('neonDrafts').value=snap.shot_code;
      await openDraft(snap.shot_code);
      notice('Enregistré dans Neon · ' + snap.shot_code + ' · révision ' + currentRevision + '. Aucune vidéo générée.');
    }catch(e){notice('Enregistrement non effectué : '+e.message)}
    finally {setBusy(false)}
  });
  // Clearing project data locally must not carry a previous revision to a new shot.
  el('clear').addEventListener('click',()=>{currentRevision=0;el('neonDrafts').value='';});
})();
