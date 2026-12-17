// declaration.js  (auth-gated)
// Twee modi:
//   GET ?year=2026&categorie=praktijkkosten
//       -> { ok, items:[{nr, datum, leverancier, excl, btw, incl, fileId, bestand}], xlsx_base64 }
//   GET ?fileId=<drive id>
//       -> { ok, mimeType, base64 }   (één bon; de browser bouwt de zip)
// De zip wordt in de browser gemaakt omdat een Netlify-functie max ~6 MB mag
// teruggeven en na 10 s stopt — te krap voor een jaar aan bonfoto's.

const { clients, ensureSheet, readSheet } = require('./_google');
const { buildDeclarationWorkbook } = require('./_xlsx');
const { verify } = require('./_auth');

const JSONH = { 'Content-Type': 'application/json' };
const reply = (statusCode, obj) => ({ statusCode, headers: JSONH, body: JSON.stringify(obj) });
const n = (x) => (typeof x === 'number' ? x : Number(String(x == null ? '' : x).replace(',', '.')) || 0);
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const MAX_B64 = 5.7 * 1024 * 1024; // marge onder de 6 MB-responselimiet
const clean = (s) => String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/[. ]+$/, '');
const fileIdOf = (url) => (String(url || '').match(/\/d\/([a-zA-Z0-9_-]+)/) || [])[1] || null;
const sortKey = (datum) => { const [d, m, y] = String(datum).split('-').map(Number); return (y || 0) * 10000 + (m || 0) * 100 + (d || 0); };

async function fileMimeMap(drive) {
  // drive.file-scope: list ziet alleen bestanden die deze app zelf heeft aangemaakt.
  const map = {};
  let pageToken;
  do {
    const { data } = await drive.files.list({
      q: "mimeType != 'application/vnd.google-apps.folder' and mimeType != 'application/vnd.google-apps.spreadsheet' and trashed = false",
      fields: 'nextPageToken, files(id, mimeType)', pageSize: 1000, pageToken,
    });
    data.files.forEach((f) => { map[f.id] = f.mimeType; });
    pageToken = data.nextPageToken;
  } while (pageToken);
  return map;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return reply(405, { ok: false, error: 'Gebruik GET.' });
  if (!verify(event)) return reply(401, { ok: false, error: 'Niet ingelogd.' });
  if (!process.env.GOOGLE_REFRESH_TOKEN) return reply(500, { ok: false, error: 'Google-credentials niet geconfigureerd.' });

  const qs = event.queryStringParameters || {};
  const { drive, sheets } = clients();

  // ---- Modus 2: één bestand ----
  if (qs.fileId) {
    if (!/^[a-zA-Z0-9_-]{10,}$/.test(qs.fileId)) return reply(400, { ok: false, error: 'Ongeldig fileId.' });
    try {
      const meta = await drive.files.get({ fileId: qs.fileId, fields: 'mimeType, size' });
      const res = await drive.files.get({ fileId: qs.fileId, alt: 'media' }, { responseType: 'arraybuffer' });
      const base64 = Buffer.from(res.data).toString('base64');
      if (base64.length > MAX_B64) return reply(413, { ok: false, error: 'Bestand te groot om mee te zippen — haal deze uit Drive.' });
      return reply(200, { ok: true, mimeType: meta.data.mimeType, base64 });
    } catch (err) {
      return reply(502, { ok: false, error: `Bestand ophalen mislukt: ${err.message}` });
    }
  }

  // ---- Modus 1: overzicht ----
  const year = String(qs.year || '').trim();
  const categorie = String(qs.categorie || '').trim();
  if (!/^\d{4}$/.test(year) || !categorie) return reply(400, { ok: false, error: 'year en categorie zijn verplicht.' });

  try {
    const sheetId = await ensureSheet(drive, sheets);
    const [rows, mimes] = await Promise.all([readSheet(sheets, sheetId), fileMimeMap(drive)]);

    const picked = rows
      .filter((r) => r[0] && String(r[0]).trim().endsWith(`-${year}`) && String(r[2] || '').trim() === categorie)
      .sort((a, b) => (sortKey(a[0]) - sortKey(b[0])) || String(a[1]).localeCompare(String(b[1]), 'nl'));

    const items = picked.map((r, i) => {
      const nr = String(i + 1).padStart(3, '0');
      const fileId = fileIdOf(r[8]);
      const ext = fileId && mimes[fileId] ? EXT[mimes[fileId]] || 'bin' : null;
      return {
        nr,
        datum: String(r[0]),
        leverancier: r[1] || '',
        excl: n(r[3]), btw: n(r[4]), incl: n(r[5]),
        fileId: ext ? fileId : null, // null = bestand ontbreekt of is niet (meer) leesbaar
        bestand: ext ? `${nr} ${clean(r[0])} ${clean(r[1])}.${ext}` : null,
      };
    });

    const wb = buildDeclarationWorkbook(items, year, categorie);
    const xlsx_base64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    return reply(200, { ok: true, items, xlsx_base64 });
  } catch (err) {
    return reply(502, { ok: false, error: `Overzicht maken mislukt: ${err.message}` });
  }
};
