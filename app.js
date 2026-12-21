{
// ---------- utilities ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const short = id => String(id || '').split('/').pop();
const fmt = n => Number(n || 0).toLocaleString('en');
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const NOW = new Date();
const YEAR = NOW.getFullYear();
// fraction of the year elapsed, used to project this year's citations
const YEAR_FRAC = Math.max(0.08, (NOW - new Date(YEAR, 0, 1)) / (new Date(YEAR + 1, 0, 1) - new Date(YEAR, 0, 1)));

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const status = (msg, err) => { const el = $('#status'); el.textContent = msg || ''; el.classList.toggle('err', !!err); };

// ---------- OpenAlex ----------
const OA = 'https://api.openalex.org';
const WORK_FIELDS = 'id,doi,display_name,publication_year,publication_date,type,cited_by_count,counts_by_year,primary_location,topics,keywords,open_access,fwci,citation_normalized_percentile,abstract_inverted_index';
const CITE_FIELDS = 'id,doi,display_name,publication_date,authorships,primary_location,referenced_works';

async function oa(path, params = {}) {
  const u = new URL(OA + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const key = store.get('oaKey', '');
  if (key) u.searchParams.set('api_key', key);
  let r;
  try { r = await fetch(u); } catch { throw new Error('Could not reach OpenAlex. Check your connection.'); }
  if (!r.ok) {
    if (r.status === 404) throw new Error('This identifier was not found in OpenAlex.');
    if (r.status === 429) throw new Error('The free daily OpenAlex limit has been reached. Add a free API key in Settings.');
    if (r.status === 401 || r.status === 403) throw new Error('OpenAlex rejected the API key. Check it in Settings.');
    throw new Error(`OpenAlex returned an error (${r.status}).`);
  }
  return r.json();
}

async function listAll(path, params, max = 1000) {
  let cursor = '*'; const out = [];
  while (cursor && out.length < max) {
    const j = await oa(path, { ...params, 'per-page': 200, cursor });
    out.push(...j.results);
    cursor = j.meta?.next_cursor;
    if (!j.results.length) break;
  }
  return out;
}

function parseInput(s) {
  s = s.trim();
  if (/scholar\.google/i.test(s)) return { error: 'Google Scholar has no API and blocks automated access. Enter your ORCID instead (find it at orcid.org) and the same data will be pulled from OpenAlex.' };
  const orcid = s.match(/(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/i);
  if (orcid) return { path: `/authors/orcid:${orcid[1].toUpperCase()}`, id: orcid[1].toUpperCase() };
  const a = s.match(/\b(A\d{5,})\b/i);
  if (a) return { path: `/authors/${a[1].toUpperCase()}`, id: a[1].toUpperCase() };
  return { error: 'Unrecognised format. Enter an ORCID (0000-0000-0000-0000) or an OpenAlex author ID (A123…).' };
}

// ---------- loading ----------
let current = null;

async function load(input) {
  const p = parseInput(input);
  if (p.error) { status(p.error, true); return; }
  $('#out').innerHTML = '';
  try {
    status('Finding the profile…');
    const author = await oa(p.path);
    const aid = short(author.id);
    status(`Downloading works by ${author.display_name}…`);
    const works = await listAll('/works', { filter: `author.id:${aid}`, select: WORK_FIELDS, sort: 'cited_by_count:desc' });
    status('Finding who cites you…');
    const ids = works.filter(w => w.cited_by_count > 0).map(w => short(w.id));
    const seen = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const j = await oa('/works', { filter: `cites:${ids.slice(i, i + 50).join('|')}`, sort: 'publication_date:desc', 'per-page': 200, select: CITE_FIELDS });
      for (const w of j.results) seen.set(w.id, w);
    }
    const citing = [...seen.values()].sort((a, b) => String(b.publication_date).localeCompare(String(a.publication_date)));
    const snap = snapshot(aid, works, author.cited_by_count);
    current = { author, works, citing, snap, aid };
    try { history.replaceState(null, '', '?id=' + encodeURIComponent(p.id)); } catch {}
    store.set('lastId', p.id);
    status('');
    $('#intro').hidden = true;
    render();
  } catch (e) {
    status(e.message, true);
  }
}

// Local snapshots: they let us say "+N citations since your last visit".
function snapshot(aid, works, total) {
  const k = 'snaps:' + aid;
  let s = store.get(k, []);
  const t = today();
  const base = [...s].reverse().find(x => x.date < t) || null;
  s = s.filter(x => x.date !== t);
  s.push({ date: t, total, w: Object.fromEntries(works.map(w => [short(w.id), w.cited_by_count])) });
  store.set(k, s.slice(-120));
  return base;
}

// ---------- analysis ----------
const cby = (w, y) => (w.counts_by_year || []).find(c => c.year === y)?.cited_by_count || 0;

function enrich(works, base) {
  return works.map(w => {
    const id = short(w.id);
    const cy = cby(w, YEAR), cp = cby(w, YEAR - 1);
    const proj = cy / YEAR_FRAC;
    const delta = base && base.w[id] != null ? w.cited_by_count - base.w[id] : null;
    const rising = cy >= 3 && proj >= 1.5 * Math.max(cp, 1);
    const pct = w.citation_normalized_percentile?.value;
    return { ...w, sid: id, cy, cp, proj, delta, rising, pct,
      venue: w.primary_location?.source?.display_name || '',
      url: w.doi || w.id, isOA: !!w.open_access?.is_oa };
  });
}

// Types that count as a "paper" (leaves out datasets, reports, errata…).
const PAPER = new Set(['article', 'preprint', 'review', 'book-chapter', 'book', 'letter']);

// The topic profile is inferred from the topics OpenAlex assigns to each paper.
// Many researchers change field over time, so CURRENT research (recent papers
// weigh much more) is kept apart from the CAREER view (all years).
function profile(works, allWorks = works) {
  const add = (m, k, v, extra) => { if (!k) return; const e = m.get(k) || { name: k, w: 0, n: 0, ...extra }; e.w += v; e.n++; m.set(k, e); };
  const top = (m, n) => [...m.values()].sort((a, b) => b.w - a.w).slice(0, n);
  const now = { topics: new Map(), subs: new Map(), fields: new Map(), kws: new Map() };
  const all = { fields: new Map() };
  const papers = works.filter(w => PAPER.has(w.type));
  for (const w of allWorks) if (PAPER.has(w.type)) add(all.fields, fieldOf(w), 1);
  // "Current" = last 3 years; the window widens if there are too few papers.
  let span = 2;
  while (span < 10 && papers.filter(w => YEAR - w.publication_year <= span).length < 4) span++;
  for (const w of papers) {
    const age = Math.max(0, YEAR - (w.publication_year || YEAR));
    const t = w.topics?.[0];
    if (age > span) continue;
    const rec = 0.5 ** (age / 1.5); // within the window, newer papers weigh more
    if (t) {
      add(now.topics, t.display_name, rec * (t.score || 1), { field: t.field?.display_name });
      add(now.subs, t.subfield?.display_name, rec);
      add(now.fields, t.field?.display_name, rec);
    }
    for (const k of w.keywords || []) add(now.kws, k.display_name, rec * (k.score || 0.5));
  }
  return {
    topics: top(now.topics, 6), subfields: top(now.subs, 3).map(x => x.name), fields: top(now.fields, 3).map(x => x.name),
    keywords: top(now.kws, 12).map(x => x.name), history: top(all.fields, 6), since: YEAR - span,
  };
}

// ---------- followed and unfollowed works ----------
// People can stop following a single work or a whole field (a research line they
// left). Unfollowed works stay in the totals and the table, but are left out of
// what's new, the research profile, the opportunities and the AI radar.
const fieldOf = w => w.topics?.[0]?.field?.display_name || '';
const getMute = aid => { const m = store.get('mute:' + aid, {}); return { works: m.works || [], fields: m.fields || [], keep: m.keep || [] }; };
const isMuted = (w, m) => !m.keep.includes(w.sid) && (m.works.includes(w.sid) || m.fields.includes(fieldOf(w)));
const toggleIn = (arr, v) => (arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]);

function setMute(m) {
  store.set('mute:' + current.aid, m);
  const y = scrollY;
  render();
  scrollTo(0, y);
}

function toggleWork(sid) {
  const m = getMute(current.aid);
  const w = current.enriched.find(x => x.sid === sid);
  if (!w) return;
  if (isMuted(w, m)) {
    m.works = m.works.filter(x => x !== sid);
    if (m.fields.includes(fieldOf(w))) m.keep = [...m.keep, sid];
  } else {
    m.keep = m.keep.filter(x => x !== sid);
    if (isMuted(w, m)) return setMute(m);
    m.works = [...m.works, sid];
  }
  setMute(m);
}

function toggleField(f) {
  const m = getMute(current.aid);
  m.fields = toggleIn(m.fields, f);
  // A field change resets per-work exceptions inside that field.
  const inField = new Set(current.enriched.filter(w => fieldOf(w) === f).map(w => w.sid));
  m.keep = m.keep.filter(x => !inField.has(x));
  if (!m.fields.includes(f)) m.works = m.works.filter(x => !inField.has(x));
  setMute(m);
}

// Where to deposit an open-access copy, by field.
function repoFor(field) {
  const f = (field || '').toLowerCase();
  if (/psycholog|neuro/.test(f)) return ['PsyArXiv', 'https://osf.io/preprints/psyarxiv'];
  if (/social|education|arts|humanit|econom|business/.test(f)) return ['EdArXiv / SocArXiv', 'https://osf.io/preprints/edarxiv'];
  if (/math|physic|computer|engineer/.test(f)) return ['arXiv', 'https://arxiv.org'];
  if (/medic|health|nursing/.test(f)) return ['medRxiv', 'https://www.medrxiv.org'];
  if (/bio|agri|immun|pharma|veter/.test(f)) return ['bioRxiv', 'https://www.biorxiv.org'];
  return ['Zenodo', 'https://zenodo.org'];
}

function citers(citing, aid) {
  const authors = new Map(), venues = new Map();
  for (const c of citing) {
    const self = (c.authorships || []).some(a => short(a.author?.id) === aid);
    if (self) continue;
    for (const a of c.authorships || []) {
      const id = a.author?.id; if (!id) continue;
      const e = authors.get(id) || { name: a.author.display_name, inst: '', n: 0, id };
      e.n++; e.inst = a.institutions?.[0]?.display_name || e.inst;
      authors.set(id, e);
    }
    const v = c.primary_location?.source?.display_name;
    if (v) venues.set(v, (venues.get(v) || 0) + 1);
  }
  return {
    authors: [...authors.values()].sort((a, b) => b.n - a.n).slice(0, 10),
    venues: [...venues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
  };
}

function opportunities(all, prof, who) {
  const out = [];
  const works = all.filter(w => PAPER.has(w.type));
  for (const w of works.filter(w => w.rising).slice(0, 4)) out.push({ hot: true, kind: 'Rising paper', title: w.display_name, url: w.url,
    text: `${w.cy} citations this year (${w.cp} last year). A good moment to present it at a conference, ask for an invited talk or nominate it for a paper award.` });
  for (const w of works.filter(w => w.pct >= 0.9).slice(0, 3)) out.push({ hot: true, kind: 'Top 10% in its field', title: w.display_name, url: w.url,
    text: `Cited more than ${Math.floor(w.pct * 100)}% of comparable papers. Highlight it in your CV, grant applications and award nominations.` });
  for (const w of works.filter(w => !w.isOA && w.publication_year >= YEAR - 8).sort((a, b) => b.cited_by_count - a.cited_by_count).slice(0, 3)) {
    const [repo, repoUrl] = repoFor(w.topics?.[0]?.field?.display_name);
    out.push({ kind: 'Not open access', title: w.display_name, url: w.url,
      text: `OpenAlex finds no open version. If your publisher agreement allows it, deposit a copy in your university repository or on ${repo}: open papers tend to get more readers and citations.`,
      links: [[repo, repoUrl], ['Journal policy (Open Policy Finder)', 'https://openpolicyfinder.jisc.ac.uk/']] });
  }
  for (const w of works.filter(w => w.publication_year >= YEAR - 2 && w.cited_by_count <= 2).slice(0, 3)) out.push({ kind: 'Recent and still under the radar', title: w.display_name, url: w.url,
    text: 'Few citations so far. Give it visibility: a social media thread with one key figure, a blog post, a piece for The Conversation, or a press release with your university press office.',
    links: [['The Conversation', 'https://theconversation.com/become-an-author']] });
  for (const a of who.authors.filter(a => a.n >= 3).slice(0, 3)) out.push({ kind: 'Potential collaborator', title: a.name, url: a.id,
    text: `Has cited you ${a.n} times${a.inst ? ` (${a.inst})` : ''}. A good contact to collaborate with, invite to a seminar or co-organise a conference symposium.` });
  return out;
}

function searchLinks(prof) {
  const g = q => 'https://www.google.com/search?q=' + encodeURIComponent(q);
  return prof.keywords.slice(0, 6).map(k => ({ k, links: [
    ['Conferences (WikiCFP)', 'http://www.wikicfp.com/cfp/servlet/tool.search?q=' + encodeURIComponent(k) + '&year=f'],
    ['Calls ' + (YEAR + 1), g(`"${k}" conference "call for papers" ${YEAR + 1}`)],
    ['Special issues', g(`"${k}" "special issue" "call for papers"`)],
    ['Awards', g(`"${k}" award OR prize researchers ${YEAR + 1}`)],
  ]}));
}

// ---------- view ----------
function spark(w) {
  const ys = []; for (let y = YEAR - 7; y <= YEAR; y++) ys.push(cby(w, y));
  const m = Math.max(1, ...ys), W = 96, H = 24, st = W / (ys.length - 1);
  const pts = ys.map((v, i) => `${(i * st).toFixed(1)},${(H - 2 - (v / m) * (H - 4)).toFixed(1)}`).join(' ');
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="Citations per year, last 8 years: ${ys.join(', ')}"><polyline fill="none" stroke="currentColor" stroke-width="1.6" points="${pts}"/><circle cx="${W - 1.5}" cy="${(H - 2 - (ys.at(-1) / m) * (H - 4)).toFixed(1)}" r="2.2" fill="var(--red)"/></svg>`;
}

let sortKey = 'cited_by_count', sortDir = -1, filterText = '', showMuted = true;

function render() {
  const { author, works: raw, citing, snap, aid } = current;
  const mute = getMute(aid);
  const works = enrich(raw, snap).map(w => ({ ...w, muted: isMuted(w, mute) }));
  const active = works.filter(w => !w.muted);
  const activeIds = new Set(active.map(w => w.id));
  const mutedCount = works.length - active.length;
  // Citing works count only if they cite at least one followed work.
  const citingActive = citing.filter(c => (c.referenced_works || []).some(r => activeIds.has(r)));
  const prof = profile(active, works);
  const who = citers(citingActive, aid);
  const opps = opportunities(active, prof, who);
  const st = author.summary_stats || {};
  const years = (author.counts_by_year || []).filter(c => c.year <= YEAR).sort((a, b) => a.year - b.year);
  const thisY = years.find(c => c.year === YEAR)?.cited_by_count || 0;
  const lastY = years.find(c => c.year === YEAR - 1)?.cited_by_count || 0;
  const totalDelta = snap ? author.cited_by_count - snap.total : null;
  const inst = (author.last_known_institutions || []).map(i => i.display_name).filter(Boolean).slice(0, 2).join(' · ');
  const titleOf = new Map(raw.map(w => [w.id, w.display_name]));
  const maxY = Math.max(1, ...years.map(c => c.cited_by_count));
  const maxT = Math.max(0.01, ...prof.topics.map(t => t.w));
  const maxH = Math.max(1, ...prof.history.map(t => t.n));
  const changed = active.filter(w => w.delta > 0).sort((a, b) => b.delta - a.delta);
  const newCites = changed.reduce((n, w) => n + w.delta, 0);
  const mutedNote = mutedCount ? `<p class="hint">${mutedCount} unfollowed ${mutedCount === 1 ? 'work is' : 'works are'} left out here, in your research profile, the opportunities and the AI radar. Change this in your career fields or in the list of all works.</p>` : '';

  $('#out').innerHTML = `
  <section class="hero wrap">
    <h1>${esc(author.display_name)}</h1>
    <div class="who">
      ${inst ? `<span>${esc(inst)}</span>` : ''}
      ${author.orcid ? `<a href="${esc(author.orcid)}" target="_blank" rel="noopener">ORCID</a>` : ''}
      <a href="${esc(author.id)}" target="_blank" rel="noopener">OpenAlex profile</a>
      <span>Updated ${esc(today())}</span>
    </div>
    <div class="figs">
      <div class="fig big"><b>${fmt(author.cited_by_count)}</b><span>total citations ${totalDelta ? `<span class="delta">+${fmt(totalDelta)} since ${esc(snap.date)}</span>` : ''}</span></div>
      <div class="fig"><b>${fmt(thisY)}</b><span>citations in ${YEAR} (${fmt(lastY)} in ${YEAR - 1})</span></div>
      <div class="fig"><b>${fmt(st.h_index)}</b><span>h-index</span></div>
      <div class="fig"><b>${fmt(st.i10_index)}</b><span>i10-index</span></div>
      <div class="fig"><b>${fmt(raw.length)}</b><span>works</span></div>
    </div>
  </section>

  <section class="band soft"><div class="wrap">
    <h2>What's new</h2>
    ${!snap ? `<p class="lead">This is the first time this profile is analysed in this browser. Come back in a few days to see the new citations for each paper here.</p>`
      : changed.length ? `<p class="lead">Since ${esc(snap.date)} you have <b>${fmt(newCites)}</b> new citations across ${changed.length} ${changed.length === 1 ? 'paper' : 'papers'}.</p>
        <ul class="list">${changed.slice(0, 8).map(w => `<li><span class="tag red">+${w.delta}</span><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.display_name)}</a></li>`).join('')}</ul>`
      : `<p class="lead">No new citations since ${esc(snap.date)}.</p>`}
    ${mutedNote}
  </div></section>

  <section class="band"><div class="wrap grid2">
    <div>
      <h2>Your research profile</h2>
      <p class="lead">Right now you mostly work on <b>${esc(prof.subfields.slice(0, 2).join(' and ') || 'a range of topics')}</b>${prof.fields[0] ? ` (field: ${esc(prof.fields[0])})` : ''}.</p>
      <h3>Current research (since ${prof.since})</h3>
      <div class="bars">${prof.topics.map(t => `<div class="bar"><div>${esc(t.name)}<i style="width:${(t.w / maxT * 100).toFixed(0)}%"></i></div><em>${t.n}</em></div>`).join('')}</div>
      ${prof.keywords.length ? `<ul class="chips" aria-label="Keywords of your current research">${prof.keywords.map(k => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}
      <h3 style="margin-top:28px">Career (all years)</h3>
      <div class="bars">${prof.history.map(t => { const off = mute.fields.includes(t.name); return `<div class="bar field ${off ? 'off' : ''}"><div>${esc(t.name)}${off ? ' <span class="tag line">not followed</span>' : ''}<i style="width:${(t.n / maxH * 100).toFixed(0)}%"></i></div><em>${t.n}</em><button type="button" class="mini" data-field="${esc(t.name)}" aria-pressed="${!off}">${off ? 'Follow' : 'Unfollow'}</button></div>`; }).join('')}</div>
      <p class="hint">Topics OpenAlex assigns to each paper; the number is how many papers cover it. In current research, recent papers weigh much more than older ones. Unfollow a field you no longer work on to leave its papers out of what's new, your profile, the opportunities and the AI radar.</p>
    </div>
    <div>
      <h2>Citations per year</h2>
      <div class="years">${years.map(c => `<div class="${c.year === YEAR ? 'now' : ''}"><b>${fmt(c.cited_by_count)}</b><i style="height:${(c.cited_by_count / maxY * 85).toFixed(1)}%"></i></div>`).join('')}</div>
      <div class="yl">${years.map(c => `<span>${String(c.year).slice(2)}</span>`).join('')}</div>
      <p class="hint">${YEAR} is not over yet. OpenAlex covers the last 10 years at most.</p>
    </div>
  </div></section>

  <section class="band soft"><div class="wrap">
    <h2>Ways to boost your impact</h2>
    <div id="radar" class="radar"></div>
    <h3 class="sub">Quick wins from your citation data</h3>
    ${opps.length ? `<div class="opps">${opps.map(o => `<article class="opp ${o.hot ? 'hot' : ''}">
      <div class="kind">${esc(o.kind)}</div>
      <h3><a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.title)}</a></h3>
      <p>${esc(o.text)}</p>
      ${o.links ? `<div class="links">${o.links.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join('')}</div>` : ''}
    </article>`).join('')}</div>` : '<p>Not enough data yet to suggest actions.</p>'}
    ${prof.keywords.length ? `<h2 style="margin-top:40px">Find conferences, awards and special issues</h2>
    <p class="lead">Ready-made searches built from the keywords of your current research.</p>
    <ul class="list">${searchLinks(prof).map(s => `<li><h3>${esc(s.k)}</h3><div class="links">${s.links.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join('')}</div></li>`).join('')}</ul>` : ''}
  </div></section>

  <section class="band"><div class="wrap grid2">
    <div>
      <h2>Who cited you recently</h2>
      <ul class="list">${citingActive.slice(0, 12).map(c => {
        const self = (c.authorships || []).some(a => short(a.author?.id) === aid);
        const names = (c.authorships || []).slice(0, 3).map(a => a.author?.display_name).filter(Boolean).join(', ') + ((c.authorships || []).length > 3 ? ' et al.' : '');
        const cited = (c.referenced_works || []).filter(r => activeIds.has(r)).map(r => titleOf.get(r));
        return `<li>${self ? '<span class="tag line">self-citation</span>' : ''}<a href="${esc(c.doi || c.id)}" target="_blank" rel="noopener">${esc(c.display_name)}</a>
          <div class="meta">${esc(names)} · ${esc(c.primary_location?.source?.display_name || '')} · ${esc(c.publication_date || '')}</div>
          ${cited.length ? `<div class="meta">Cites: ${esc(cited.slice(0, 2).join(' · '))}</div>` : ''}</li>`;
      }).join('') || '<li>No citations yet.</li>'}</ul>
    </div>
    <div>
      <h2>Who cites you most</h2>
      <ul class="list">${who.authors.map(a => `<li><span class="tag">${a.n}</span><a href="${esc(a.id)}" target="_blank" rel="noopener">${esc(a.name)}</a>${a.inst ? `<div class="meta">${esc(a.inst)}</div>` : ''}</li>`).join('') || '<li>No data yet.</li>'}</ul>
      <h2 style="margin-top:32px">Where you are cited</h2>
      <p class="hint">The journals that cite you most are where your audience is: good targets for your next papers and for special issues.</p>
      <ul class="list">${who.venues.map(([v, n]) => `<li><span class="tag">${n}</span>${esc(v)}</li>`).join('') || '<li>No data yet.</li>'}</ul>
      <p class="hint">Based on the most recent citing works, excluding self-citations.</p>
    </div>
  </div></section>

  <section class="band soft"><div class="wrap">
    <h2>All works</h2>
    <div class="tools"><div><label for="flt" class="hint">Filter by title or journal</label><input id="flt" value="${esc(filterText)}" placeholder="Type to filter"></div>
      ${mutedCount ? `<label class="check"><input type="checkbox" id="showmuted" ${showMuted ? 'checked' : ''}> Show ${mutedCount} unfollowed ${mutedCount === 1 ? 'work' : 'works'}</label>` : ''}</div>
    <div id="tbl"></div>
  </div></section>`;

  current.enriched = works;
  current.active = active;
  current.prof = prof;
  current.institutions = (author.last_known_institutions || []).map(i => [i.display_name, i.country_code].filter(Boolean).join(', '));
  drawTable();
  drawRadar();
  $('#flt').addEventListener('input', e => { filterText = e.target.value; drawTable(); });
  $('#showmuted')?.addEventListener('change', e => { showMuted = e.target.checked; drawTable(); });
  for (const b of document.querySelectorAll('[data-field]')) b.addEventListener('click', () => toggleField(b.dataset.field));
}

const COLS = [
  ['display_name', 'Work', false], ['publication_year', 'Year', true], ['cited_by_count', 'Citations', true],
  ['cy', `${YEAR}`, true], ['delta', 'New', true], ['pct', 'Percentile', true], [null, 'Trend', false], [null, 'Following', false],
];

function drawTable() {
  const f = filterText.toLowerCase();
  const rows = current.enriched.filter(w => (showMuted || !w.muted) && (!f || (w.display_name + ' ' + w.venue).toLowerCase().includes(f)))
    .sort((a, b) => { const x = a[sortKey] ?? -1, y = b[sortKey] ?? -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortDir; });
  $('#tbl').innerHTML = `<table class="stack"><thead><tr>${COLS.map(([k, l, n]) => `<th class="${n ? 'n' : ''}" ${k ? `aria-sort="${sortKey === k ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}"` : ''}>${k ? `<button data-k="${k}">${esc(l)}${sortKey === k ? (sortDir > 0 ? ' ↑' : ' ↓') : ''}</button>` : esc(l)}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(w => `<tr class="${w.muted ? 'off' : ''}">
    <td data-l="Work"><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.display_name)}</a>
      <div class="meta">${w.muted ? '<span class="tag line">not followed</span>' : ''}${w.rising ? '<span class="tag red">rising</span>' : ''}${w.isOA ? '<span class="tag line">open access</span>' : ''}${esc(w.venue)}</div></td>
    <td data-l="Year" class="n">${esc(w.publication_year ?? '')}</td>
    <td data-l="Citations" class="n"><b>${fmt(w.cited_by_count)}</b></td>
    <td data-l="${YEAR}" class="n">${fmt(w.cy)}</td>
    <td data-l="New" class="n">${w.delta > 0 ? `<span class="delta">+${w.delta}</span>` : w.delta === 0 ? '0' : ''}</td>
    <td data-l="Percentile" class="n">${w.pct != null ? Math.floor(w.pct * 100) : ''}</td>
    <td data-l="Trend">${spark(w)}</td>
    <td data-l="Following"><button type="button" class="mini" data-work="${esc(w.sid)}" aria-pressed="${!w.muted}" aria-label="${w.muted ? 'Follow' : 'Unfollow'}: ${esc(w.display_name)}">${w.muted ? 'Follow' : 'Unfollow'}</button></td>
  </tr>`).join('')}</tbody></table>
  <p class="hint">Percentile: where the paper ranks against papers from the same field and year (100 = most cited). New: citations since your last visit.</p>`;
  for (const b of document.querySelectorAll('#tbl [data-work]')) b.addEventListener('click', () => toggleWork(b.dataset.work));
  for (const b of document.querySelectorAll('#tbl th button')) b.addEventListener('click', () => {
    const k = b.dataset.k; if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'display_name' ? 1 : -1; } drawTable();
  });
}

// ---------- AI opportunity radar ----------
// The work itself is in radar.js, loaded only when a run starts.
const TYPE_LABEL = { conference: 'Conference', workshop: 'Workshop', award: 'Award', special_issue: 'Special issue', other: 'Opportunity' };
const isHttp = u => /^https?:\/\//i.test(String(u || ''));
let radarRun = null, radarError = '';
const OR_DEFAULT = 'anthropic/claude-opus-5.5';

function aiConfig() {
  if (store.get('aiProvider', 'anthropic') === 'openrouter') {
    const model = store.get('orModel', '') || OR_DEFAULT;
    return { provider: 'openrouter', apiKey: store.get('orKey', ''), model, label: `${model} through OpenRouter` };
  }
  return { provider: 'anthropic', apiKey: store.get('anthKey', ''), model: null, label: 'Claude Opus 5.5 from Anthropic' };
}

// Recent papers drive the search; rising older papers are added because they are worth promoting now.
function radarPapers() {
  const P = current.active.filter(w => PAPER.has(w.type));
  const recent = P.filter(w => w.publication_year >= current.prof.since)
    .sort((a, b) => b.publication_year - a.publication_year || b.cited_by_count - a.cited_by_count).slice(0, 8);
  const rising = P.filter(w => !recent.includes(w) && w.rising).slice(0, 2);
  return [...recent, ...rising];
}

function daysLeft(d) {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, day) - t) / 864e5);
}

function radarCard(o, titleOf) {
  const left = o.deadline ? daysLeft(o.deadline) : null;
  const dl = o.deadline
    ? `<b>Deadline ${esc(o.deadline)}</b> ${left < 0 ? '<span class="tag line">passed</span>' : `<span class="${left <= 30 ? 'soon' : ''}">(${left} ${left === 1 ? 'day' : 'days'} left)</span>`}`
    : '<b>No confirmed deadline</b>';
  const fits = o.paper_ids.map(id => titleOf.get(id)).filter(Boolean);
  return `<article class="opp ${o.fit >= 8 ? 'hot' : ''}">
    <div class="kind">${esc(TYPE_LABEL[o.type] || 'Opportunity')} · fit ${o.fit}/10</div>
    <h3>${isHttp(o.url) ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.name)}</a>` : esc(o.name)}</h3>
    <div class="meta">${esc([o.organizer, o.location, o.event_dates].filter(Boolean).join(' · '))}</div>
    <p>${dl}${o.deadline_note ? `<br><span class="meta">${esc(o.deadline_note)}</span>` : ''}</p>
    <p>${esc(o.why)}</p>
    ${o.action ? `<p><b>Next step:</b> ${esc(o.action)}</p>` : ''}
    ${fits.length ? `<p class="meta">Fits: ${esc(fits.join(' · '))}</p>` : ''}
  </article>`;
}

function drawRadar() {
  const el = $('#radar');
  if (!el || !current) return;
  const saved = store.get('radar:' + current.aid, null);
  const ai = aiConfig();
  const hasKey = !!ai.apiKey;
  const running = radarRun && radarRun.aid === current.aid;
  const titleOf = new Map(current.enriched.map(w => [w.sid, w.display_name]));
  const list = saved ? [...saved.opportunities].sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || b.fit - a.fit) : [];
  el.innerHTML = `
    <div class="radar-head">
      <div>
        <h3>AI opportunity radar</h3>
        <p>An AI model searches the web for conferences, awards and special issues with real deadlines that fit the papers you follow. It uses your own API key from Anthropic or OpenRouter, takes a few minutes and is billed to that account. The cost is shown after each run.</p>
        <p class="hint">Using ${esc(ai.label)}. Change it in Settings.</p>
      </div>
      ${hasKey || running ? `<button type="button" id="radar-btn" class="${running ? 'ghost' : ''}">${running ? 'Stop' : saved ? 'Run again' : 'Run the radar'}</button>`
        : `<button type="button" id="radar-key" class="ghost">Add an API key</button>`}
    </div>
    ${!hasKey && !running ? `<p class="hint">Add your ${ai.provider === 'openrouter' ? 'OpenRouter' : 'Anthropic'} API key in Settings to use the radar. It is stored only in this browser and sent only to that provider.</p>` : ''}
    ${running ? `<div class="log" role="status" aria-live="polite"><p><b>Researching…</b> This usually takes a few minutes.</p><ul>${radarRun.log.slice(-6).map(l => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}
    ${radarError && !running ? `<p class="status err">${esc(radarError)}</p>` : ''}
    ${saved && !running ? `
      <p class="hint">Last run on ${esc(saved.date)} · ${saved.opportunities.length} results · ${fmt(saved.usage?.searches)} searches · ${saved.costKind === 'reported' ? `cost $${Number(saved.cost || 0).toFixed(2)} (reported by OpenRouter)` : `about $${Number(saved.cost || 0).toFixed(2)} (estimate at list prices)`}${saved.model ? ` · ${esc(saved.model)}` : ''}</p>
      ${saved.summary ? `<p class="lead">${esc(saved.summary)}</p>` : ''}
      ${list.length ? `<div class="opps">${list.map(o => radarCard(o, titleOf)).join('')}</div>` : '<p>No matching opportunities were found this time.</p>'}
      <p class="hint">Found by AI with web search. Check each call on its official page before you rely on a date.</p>` : ''}`;
  $('#radar-btn')?.addEventListener('click', toggleRadar);
  $('#radar-key')?.addEventListener('click', () => { $('.settings').open = true; $(aiConfig().provider === 'openrouter' ? '#orkey' : '#akey').focus(); });
}

async function toggleRadar() {
  if (radarRun) { radarRun.ctrl.abort(); return; }
  const ai = aiConfig();
  if (!ai.apiKey || !current) return;
  const run = radarRun = { aid: current.aid, ctrl: new AbortController(), log: [] };
  radarError = '';
  drawRadar();
  try {
    const { runRadar } = await import('./radar.js');
    const res = await runRadar({
      provider: ai.provider, model: ai.model, apiKey: ai.apiKey, today: today(), signal: run.ctrl.signal,
      profile: { ...current.prof, institutions: current.institutions },
      papers: radarPapers(),
      onProgress: line => { run.log.push(line); drawRadar(); },
    });
    store.set('radar:' + run.aid, { date: today(), ...res });
  } catch (e) {
    radarError = e.message;
  }
  radarRun = null;
  drawRadar();
}

// ---------- start ----------
$('#search').addEventListener('submit', e => { e.preventDefault(); load($('#q').value); });
const keyEl = $('#key');
keyEl.value = store.get('oaKey', '');
keyEl.addEventListener('change', () => store.set('oaKey', keyEl.value.trim()));
// AI provider settings: [element id, storage key]
for (const [id, key] of [['akey', 'anthKey'], ['orkey', 'orKey'], ['ormodel', 'orModel']]) {
  const el = $('#' + id);
  el.value = store.get(key, '');
  el.addEventListener('change', () => { store.set(key, el.value.trim()); drawRadar(); });
}
const providerEl = $('#provider');
const showProvider = () => { $('#set-anthropic').hidden = providerEl.value !== 'anthropic'; $('#set-openrouter').hidden = providerEl.value !== 'openrouter'; };
providerEl.value = store.get('aiProvider', 'anthropic');
showProvider();
providerEl.addEventListener('change', () => { store.set('aiProvider', providerEl.value); showProvider(); drawRadar(); });

// Fill the model list once, with OpenRouter models that support tools.
let modelsLoaded = false;
$('#ormodel').addEventListener('focus', async () => {
  if (modelsLoaded) return;
  modelsLoaded = true;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/models');
    const { data } = await r.json();
    const ids = data.filter(m => (m.supported_parameters || []).includes('tools') && !m.id.endsWith(':batch')).map(m => m.id).sort();
    const list = $('#ormodels');
    for (const id of ids) { const o = document.createElement('option'); o.value = id; list.append(o); }
  } catch { modelsLoaded = false; }
});

const start = new URLSearchParams(location.search).get('id') || new URLSearchParams(location.search).get('orcid') || store.get('lastId', '');
if (start) { $('#q').value = start; load(start); }
}
