// Google 雲端硬碟同步：剪接進度存到使用者自己的雲端硬碟「Q Cut 剪接進度」資料夾
// 只用 drive.file 權限：Q Cut 只看得到自己建立的檔案，碰不到雲端硬碟裡其他東西
const CLIENT_ID = '163861502862-kf5cnroj6lsi6m6a716aas6fid1b7ujh.apps.googleusercontent.com'; // 公開的 App 識別碼，不是密碼
const SCOPE = 'https://www.googleapis.com/auth/drive.file email';
const FOLDER = 'Q Cut 剪接進度';
const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';

let gis = null, tokenClient = null, token = null, tokenExp = 0, folderId = null, email = '';
const S = { get: k => { try { return localStorage.getItem('vedit.cloud.' + k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem('vedit.cloud.' + k) : localStorage.setItem('vedit.cloud.' + k, v); } catch (e) {} } };

export const cloudAvailable = () => /^https:\/\/moloch7\.github\.io$/.test(location.origin);
export const cloudEmail = () => email || S.get('email') || '';
export const wasConnected = () => !!S.get('email');
export const isOnline = () => !!token && Date.now() < tokenExp - 60000;

function loadGis() {
  if (gis) return gis;
  gis = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => res(); s.onerror = () => rej(new Error('連不上 Google 登入服務'));
    document.head.append(s);
  });
  return gis;
}
/** 取得登入權杖。interactive=true 時可以跳出 Google 登入視窗（要在按鈕點擊時呼叫） */
export async function connect(interactive) {
  if (isOnline()) return true;
  if (!cloudAvailable()) throw new Error('雲端同步要在正式網址 moloch7.github.io 才能用');
  await loadGis();
  return new Promise((res, rej) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE, prompt: interactive ? '' : 'none', login_hint: S.get('email') || undefined,
      callback: async r => {
        if (r.error) { rej(new Error(r.error === 'access_denied' ? '你取消了登入' : 'Google 登入失敗：' + r.error)); return; }
        if (google.accounts.oauth2.hasGrantedAllScopes && !google.accounts.oauth2.hasGrantedAllScopes(r, 'https://www.googleapis.com/auth/drive.file')) { rej(new Error('登入時沒有勾選「Google 雲端硬碟」的權限。請再按一次連線，並勾選允許 Q Cut 存取雲端硬碟檔案')); return; }
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        try { const u = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + token } })).json(); email = u.email || ''; S.set('email', email); } catch (e) {}
        res(true);
      },
      error_callback: e => rej(new Error(e && e.type === 'popup_closed' ? '登入視窗被關掉了' : e && e.type === 'popup_failed_to_open' ? '瀏覽器擋住了登入視窗，請允許彈出視窗' : '需要重新登入 Google')),
    });
    tokenClient.requestAccessToken();
  });
}
export function disconnect() {
  try { if (token && window.google) google.accounts.oauth2.revoke(token, () => {}); } catch (e) {}
  token = null; tokenExp = 0; folderId = null; email = ''; S.set('email', null);
}
async function api(url, opt = {}) {
  if (!isOnline()) throw Object.assign(new Error('需要重新連線 Google'), { needAuth: true });
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + token, ...(opt.headers || {}) } });
  if (r.status === 401) { token = null; throw Object.assign(new Error('需要重新連線 Google'), { needAuth: true }); }
  if (!r.ok) {
    const t = await r.text();
    if (r.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(t)) throw new Error('Google 雲端硬碟功能還沒在 Google 那邊開啟（設定問題，請聯絡做 App 的人）');
    if (r.status === 403 && /insufficient|PERMISSION_DENIED|scope/i.test(t)) { token = null; throw Object.assign(new Error('沒有雲端硬碟權限。請中斷連線後重新連線，並勾選允許 Q Cut 存取雲端硬碟檔案'), { needAuth: true }); }
    if (r.status === 429 || r.status >= 500) throw new Error('Google 雲端硬碟暫時忙碌，稍後會再試');
    throw new Error('Google 雲端硬碟錯誤 ' + r.status + '：' + t.slice(0, 160));
  }
  return r;
}
const q = s => encodeURIComponent(s);
async function folder() {
  if (folderId) return folderId;
  const r = await (await api(`${API}/files?q=${q(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)}&fields=files(id)&spaces=drive`)).json();
  if (r.files && r.files[0]) return (folderId = r.files[0].id);
  const c = await (await api(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json();
  return (folderId = c.id);
}
const safe = s => (s || '未命名專案').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || '未命名專案';
async function findFile(pid) {
  const r = await (await api(`${API}/files?q=${q(`appProperties has { key='qcutId' and value='${pid}' } and trashed=false`)}&fields=files(id,modifiedTime)&spaces=drive`)).json();
  return r.files && r.files[0];
}
/** 上傳（或更新）一個專案的剪接進度 */
export async function uploadProject(data) {
  const fid = await folder();
  const body = JSON.stringify({ app: 'Q Cut', version: 1, exported: new Date().toISOString(), project: data });
  const meta = { name: safe(data.name) + '.qcut.json', appProperties: { qcutId: data.id, updated: String(data.updated || Date.now()) } };
  const ex = await findFile(data.id);
  if (ex) {
    await api(`${UP}/files/${ex.id}?uploadType=multipart&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'multipart/related; boundary=qcut' }, body: multipart(meta, body) });
    return ex.id;
  }
  meta.parents = [fid]; meta.mimeType = 'application/json';
  const r = await (await api(`${UP}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=qcut' }, body: multipart(meta, body) })).json();
  return r.id;
}
const multipart = (meta, body) => `--qcut\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--qcut\r\nContent-Type: application/json\r\n\r\n${body}\r\n--qcut--`;
/** 列出雲端上的專案 */
export async function listProjects() {
  const fid = await folder();
  const r = await (await api(`${API}/files?q=${q(`'${fid}' in parents and trashed=false`)}&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,size,appProperties)&pageSize=200&spaces=drive`)).json();
  return (r.files || []).map(f => ({ fileId: f.id, name: f.name.replace(/\.qcut\.json$/, ''), modified: Date.parse(f.modifiedTime), size: +f.size || 0, pid: f.appProperties && f.appProperties.qcutId }));
}
export async function downloadProject(fileId) {
  return (await api(`${API}/files/${fileId}?alt=media`)).json();
}
export async function trashProject(fileId) {
  await api(`${API}/files/${fileId}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}
