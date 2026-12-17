import { useState, useEffect, useMemo } from 'react';
import Icon from '../lib/icons.jsx';
import {
  getReceipts, exportUrl, parseDatum, fmtEur, CATEGORIES,
  getDeclaration, getDeclarationFile,
} from '../lib/api.js';

const DATUM_RE = /^\d{2}-\d{2}-\d{4}$/;
const yearsOf = (r) => [...new Set(r.map((x) => parseDatum(x.datum).y).filter(Boolean))].sort((a, b) => b - a);

export default function ExportView() {
  const [receipts, setReceipts] = useState(null);
  const [year, setYear] = useState(null);

  useEffect(() => {
    getReceipts().then((r) => {
      setReceipts(r);
      setYear(yearsOf(r)[0] || new Date().getFullYear());
    }).catch(() => setReceipts([]));
  }, []);

  const years = useMemo(() => (receipts ? yearsOf(receipts) : []), [receipts]);
  const rows = useMemo(() => (receipts || []).filter((x) => parseDatum(x.datum).y === year), [receipts, year]);
  const totaal = rows.reduce((a, x) => a + x.incl, 0);

  return (
    <div className="container">
      <div className="page-head">
        <h1 className="page-title">Export</h1>
        <p className="page-sub">Jaaroverzicht voor de accountant, of een declaratiepakket per categorie.</p>
      </div>

      <div className="export-grid">
        <div className="card">
          <h2 className="card-title">Jaaroverzicht</h2>
          <p className="card-sub">Excel met alle regels plus totalen per categorie en per maand.</p>
          <div className="field"><label>Jaar</label>
            {years.length ? (
              <select className="select" value={year || ''} onChange={(e) => setYear(+e.target.value)}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            ) : <span className="page-sub">Nog geen bonnen om te exporteren.</span>}
          </div>
          {years.length > 0 && (
            <>
              <div className="panel">
                <div className="leader"><span className="lab">Bonnen in {year}</span><span className="dots" /><span className="amt">{rows.length}</span></div>
                <div className="leader total"><span className="lab">Totaal incl.</span><span className="dots" /><span className="amt">{fmtEur(totaal)}</span></div>
              </div>
              <a className="btn" style={{ marginTop: 16 }} href={exportUrl(year)}>
                <Icon name="download" size={18} /> Download Bonnen-{year}.xlsx
              </a>
            </>
          )}
        </div>

        <DeclarationCard receipts={receipts} years={years} />
      </div>
    </div>
  );
}

function DeclarationCard({ receipts, years }) {
  const [cat, setCat] = useState('praktijkkosten');
  const [year, setYear] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total }
  const [result, setResult] = useState(null); // { count, missing:[] }
  const [err, setErr] = useState('');

  useEffect(() => { if (year == null && years.length) setYear(years[0]); }, [years, year]);

  const sel = useMemo(
    () => (receipts || []).filter((x) => x.categorie === cat && parseDatum(x.datum).y === year),
    [receipts, cat, year],
  );
  const zonderDatum = useMemo(
    () => (receipts || []).filter((x) => x.categorie === cat && !DATUM_RE.test(String(x.datum))).length,
    [receipts, cat],
  );
  const totaal = sel.reduce((a, x) => a + x.incl, 0);
  const zonderBon = sel.filter((x) => !x.bon).length;

  const download = async () => {
    setBusy(true); setErr(''); setResult(null); setProgress(null);
    try {
      const { items, xlsx_base64 } = await getDeclaration(year, cat);
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      const naam = `Declaratie ${cat} ${year}`.replace(/[\\/:*?"<>|]+/g, '-');
      zip.file(`${naam}.xlsx`, xlsx_base64, { base64: true });
      const map = zip.folder('bonnen');

      const missing = items.filter((it) => !it.fileId).map((it) => `${it.nr}  ${it.datum}  ${it.leverancier}  — bestand niet gevonden in Drive`);
      const todo = items.filter((it) => it.fileId);
      let done = 0;
      setProgress({ done, total: todo.length });

      // 3 tegelijk: snel genoeg, zonder de Drive-API te overbelasten.
      const queue = [...todo];
      const worker = async () => {
        while (queue.length) {
          const it = queue.shift();
          try {
            const f = await getDeclarationFile(it.fileId);
            map.file(it.bestand, f.base64, { base64: true });
          } catch (e) {
            missing.push(`${it.nr}  ${it.datum}  ${it.leverancier}  — ${e.message}`);
          }
          done += 1;
          setProgress({ done, total: todo.length });
        }
      };
      await Promise.all([worker(), worker(), worker()]);

      if (missing.length) {
        missing.sort();
        zip.file('ONTBREKENDE BONNEN.txt', `Deze regels staan wel in het overzicht, maar de bon zelf zit niet in deze zip:\r\n\r\n${missing.join('\r\n')}\r\n`);
      }

      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }); // foto's/PDF's zijn al gecomprimeerd
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${naam.replace(/\s+/g, '-').replace(/&/g, 'en')}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setResult({ count: items.length, missing });
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h2 className="card-title">Declaratie per categorie</h2>
      <p className="card-sub">Zip met een genummerd Excel-overzicht en alle bonnen als losse bestanden — klaar om extern te declareren.</p>

      <div className="field"><label>Categorie</label>
        <select className="select" value={cat} disabled={busy} onChange={(e) => { setCat(e.target.value); setResult(null); }}>
          {Object.keys(CATEGORIES).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <div className="field"><label>Jaar</label>
        {years.length ? (
          <select className="select" value={year || ''} disabled={busy} onChange={(e) => { setYear(+e.target.value); setResult(null); }}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        ) : <span className="page-sub">Nog geen bonnen.</span>}
      </div>

      {year && (
        <div className="panel">
          <div className="leader"><span className="lab">Bonnen</span><span className="dots" /><span className="amt">{sel.length}</span></div>
          <div className="leader"><span className="lab">Excl. btw</span><span className="dots" /><span className="amt">{fmtEur(sel.reduce((a, x) => a + x.excl, 0))}</span></div>
          <div className="leader total"><span className="lab">Totaal incl.</span><span className="dots" /><span className="amt">{fmtEur(totaal)}</span></div>
        </div>
      )}

      {zonderDatum > 0 && (
        <div className="alert warn" style={{ marginTop: 12 }}>
          <Icon name="alert" size={15} /> {zonderDatum} {zonderDatum === 1 ? 'bon' : 'bonnen'} in {cat} {zonderDatum === 1 ? 'heeft' : 'hebben'} geen geldige datum en {zonderDatum === 1 ? 'valt' : 'vallen'} buiten de export. Corrigeer de datum in Bonnetjes.
        </div>
      )}
      {zonderBon > 0 && !result && (
        <div className="alert warn" style={{ marginTop: 12 }}>
          <Icon name="alert" size={15} /> {zonderBon} {zonderBon === 1 ? 'regel heeft' : 'regels hebben'} geen gekoppelde bon; die {zonderBon === 1 ? 'staat' : 'staan'} wel in het overzicht.
        </div>
      )}

      {err && <div className="alert err" style={{ marginTop: 12 }}>{err}</div>}
      {result && (
        <div className={`alert ${result.missing.length ? 'warn' : 'ok'}`} style={{ marginTop: 12 }}>
          <Icon name={result.missing.length ? 'alert' : 'check'} size={15} /> Zip gedownload met {result.count} {result.count === 1 ? 'regel' : 'regels'}
          {result.missing.length > 0 && <> — {result.missing.length} {result.missing.length === 1 ? 'bon ontbreekt' : 'bonnen ontbreken'} (zie ONTBREKENDE BONNEN.txt in de zip)</>}.
        </div>
      )}

      <button className="btn" style={{ marginTop: 16 }} disabled={busy || !year || sel.length === 0} onClick={download}>
        <Icon name="download" size={18} />
        {busy
          ? (progress ? `Bonnen ophalen… ${progress.done}/${progress.total}` : 'Overzicht maken…')
          : 'Download declaratie (.zip)'}
      </button>
      {busy && progress && progress.total > 0 && (
        <div className="progress"><div style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></div>
      )}
    </div>
  );
}
