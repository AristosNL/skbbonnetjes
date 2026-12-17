// api.js — fetch-helpers + kleine cache voor de bonnenlijst.
const F = (p) => `/.netlify/functions/${p}`;

// Leest een functie-antwoord. Netlify geeft bij een timeout of te groot verzoek
// geen JSON terug; dat vertalen we naar een begrijpelijke melding.
async function parse(res, path) {
  const j = await res.json().catch(() => null);
  if (res.status === 401 && path !== 'login') {
    window.location.reload(); // sessie verlopen -> terug naar inlogscherm
    throw new Error('Sessie verlopen — log opnieuw in.');
  }
  if (!j) {
    if (res.status === 413) throw new Error('Bestand te groot om te verwerken.');
    if (res.status === 502 || res.status === 504) throw new Error('De server reageerde niet op tijd. Probeer het nog eens.');
    throw new Error(`Serverfout (${res.status}).`);
  }
  if (!j.ok) { const e = new Error(j.error || 'Er ging iets mis.'); e.duplicate = !!j.duplicate; throw e; }
  return j;
}

async function post(path, body) {
  const res = await fetch(F(path), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return parse(res, path);
}

export const extractReceipt = (image_base64, media_type) => post('extract-receipt', { image_base64, media_type });
export const saveReceipt = (data, image_base64, media_type) => post('save-receipt', { data, image_base64, media_type });
export const login = (password) => post('login', { password });
export const logout = () => fetch(F('logout'), { method: 'POST' });
export const checkAuth = () => fetch(F('me')).then((r) => r.ok);
export const exportUrl = (year) => F(`export-xlsx?year=${year}`);
export const resetData = () => post('reset-data', { confirm: 'VERWIJDER' });
export const deleteReceipt = (datum, leverancier, incl) => post('delete-receipt', { datum, leverancier, incl });
export const updateReceipt = (match, patch) => post('update-receipt', { match, patch });

async function getJ(path) {
  return parse(await fetch(F(path)), path);
}
export const getDeclaration = (year, categorie) => getJ(`declaration?year=${year}&categorie=${encodeURIComponent(categorie)}`);
export const getDeclarationFile = (fileId) => getJ(`declaration?fileId=${encodeURIComponent(fileId)}`);

let _cache = null;
export async function getReceipts(force = false) {
  if (force || !_cache) {
    _cache = getJ('list-receipts');
  }
  try { return (await _cache).receipts; } catch (e) { _cache = null; throw e; }
}
export function invalidateReceipts() { _cache = null; }

// Helpers
export const fmtEur = (n) => (Number(n) || 0).toLocaleString('nl-NL', { style: 'currency', currency: 'EUR' });
export const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
export const MONTHS_SHORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
export const parseDatum = (s) => { const [d, m, y] = String(s || '').split('-'); return { d: +d, m: +m, y: +y }; };
// Zelfde regel als de server: echte kalenderdag, jaar 2000 t/m volgend jaar.
export function isValidDatum(s) {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(s || '').trim());
  if (!m) return false;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const ok = dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  return ok && y >= 2000 && y <= new Date().getUTCFullYear() + 1;
}

export async function toResizedBase64(file, max = 1600, quality = 0.8) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  const image_base64 = await new Promise((r) => {
    const fr = new FileReader();
    fr.onload = () => r(fr.result.split(',')[1]);
    fr.readAsDataURL(blob);
  });
  return { image_base64, media_type: 'image/jpeg', preview: URL.createObjectURL(blob) };
}

const isPdf = (file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

// Afbeeldingen worden verkleind; PDF's gaan ongewijzigd als document mee.
const MAX_PDF = 4 * 1024 * 1024; // base64 + JSON moet onder de 6 MB-limiet van Netlify blijven

export async function filePayload(file) {
  if (isPdf(file)) {
    if (file.size > MAX_PDF) throw new Error(`PDF is ${(file.size / 1048576).toFixed(1)} MB — maximaal 4 MB. Verklein of splits het bestand.`);
    const b64 = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(fr.result.split(',')[1]);
      fr.readAsDataURL(file);
    });
    return { image_base64: b64, media_type: 'application/pdf', preview: null, isPdf: true, name: file.name };
  }
  return { ...(await toResizedBase64(file)), isPdf: false, name: file.name };
}

export const CATEGORIES = {
  kantoorbenodigdheden: null,
  hardware: null,
  'software/abonnementen': null,
  reiskosten: null,
  brandstof: null,
  horeca: null,
  representatie: null,
  'contributies & lidmaatschappen': null,
  'nascholing & congressen': null,
  'accountancy & advies': null,
  verzekeringen: null,
  'medische kosten': null,
  praktijkkosten: null,
  overig: null,
};
// Vrijgestelde bv: voorbelasting niet aftrekbaar (btw = kostprijs).
export const VAT_DEDUCTIBLE = false;
export const btwAftrekbaar = () => VAT_DEDUCTIBLE;
