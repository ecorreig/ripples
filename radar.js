// AI opportunity radar.
// Asks Claude, with web search, for upcoming conferences, awards and special issues
// that fit the researcher's recent papers. Runs entirely in the browser with the
// user's own Anthropic API key, which is sent only to Anthropic's API.

const SDK_URL = './vendor/anthropic-sdk-1.18.0.mjs';
export const MODEL = 'claude-opus-5-5';

// List prices in USD, used only to show an estimate after each run.
const PRICE = { input: 4 / 1e6, output: 20 / 1e6, cacheRead: 0.2 / 1e6, cacheWrite: 5 / 1e6, search: 10 / 1000 };

const TYPES = ['conference', 'award', 'special_issue', 'workshop', 'other'];

const REPORT_TOOL = {
  name: 'report_opportunities',
  description: 'Report the final, verified list of opportunities to the researcher. Call it exactly once, when the research is done.',
  strict: true,
  eager_input_streaming: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'opportunities'],
    properties: {
      summary: { type: 'string', description: 'Two or three plain sentences: the strongest leads and what to do first.' },
      opportunities: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'name', 'organizer', 'url', 'deadline', 'deadline_note', 'event_dates', 'location', 'paper_ids', 'fit', 'why', 'action'],
          properties: {
            type: { type: 'string', enum: TYPES },
            name: { type: 'string' },
            organizer: { type: 'string', description: 'Society, journal or institution behind it.' },
            url: { type: 'string', description: 'Official page (organizer or journal site), not an aggregator.' },
            deadline: { type: 'string', description: 'Next submission or application deadline as YYYY-MM-DD, or an empty string if rolling or not confirmed.' },
            deadline_note: { type: 'string', description: 'What the deadline is for and how sure it is, e.g. "Abstracts, confirmed on the call page".' },
            event_dates: { type: 'string', description: 'When the event takes place or the award is given; empty if not applicable.' },
            location: { type: 'string', description: 'City and country, "Online", or empty.' },
            paper_ids: { type: 'array', items: { type: 'string' }, description: 'IDs of the papers it fits, from the list given.' },
            fit: { type: 'integer', description: 'How well it fits, from 1 (weak) to 10 (excellent).' },
            why: { type: 'string', description: 'One or two sentences on why it fits these papers.' },
            action: { type: 'string', description: 'The concrete next step, e.g. "Submit a symposium proposal around papers X and Y by the deadline".' },
          },
        },
      },
    },
  },
};

const SYSTEM = `You help researchers increase the reach and impact of their published work.
You research the web for concrete, upcoming opportunities that fit specific papers: conferences and workshops to present at, awards and prizes to apply or be nominated for, and journal special issues with open calls.

How to work:
- Search for opportunities in the researcher's current field, using their topics, keywords and papers. Look at scholarly societies, major conferences in the field, journals that publish this kind of work and awards for papers or researchers.
- Check each candidate on its official page. Only report dates you have seen in a source; if a deadline is not confirmed, leave it empty and say so in deadline_note.
- Only include opportunities whose deadline is after today, or open calls with no fixed deadline, within roughly the next 12 months.
- Skip predatory or low-quality venues (for example mass-mailed "international conference" series with no scholarly society behind them, or journals with no clear editorial board).
- Prefer 6 to 12 strong matches over a long list of weak ones. Note eligibility conditions (career stage, membership, nationality) when they apply.
- Write in clear, plain English. Keep "why" and "action" short and specific.
- When you are done, call report_opportunities exactly once with the final list.`;

const abstractOf = w => {
  const ii = w.abstract_inverted_index;
  if (!ii) return '';
  const words = [];
  for (const [word, positions] of Object.entries(ii)) for (const p of positions) words[p] = word;
  return words.filter(Boolean).join(' ');
};

function buildPrompt(profile, papers, today) {
  const data = {
    today,
    researcher: {
      institutions: profile.institutions,
      current_fields: profile.fields,
      current_subfields: profile.subfields,
      current_topics: profile.topics.map(t => t.name),
      keywords: profile.keywords,
    },
    papers: papers.map(w => ({
      id: w.sid,
      title: w.display_name,
      year: w.publication_year,
      venue: w.venue,
      citations: w.cited_by_count,
      keywords: (w.keywords || []).map(k => k.display_name),
      abstract: abstractOf(w).slice(0, 1200),
    })),
  };
  return `Find upcoming opportunities to increase the impact of these papers. Today is ${today}.\n\n<researcher_data>\n${JSON.stringify(data, null, 1)}\n</researcher_data>`;
}

function addUsage(t, u) {
  if (!u) return;
  t.input += u.input_tokens || 0;
  t.output += u.output_tokens || 0;
  t.cacheRead += u.cache_read_input_tokens || 0;
  t.cacheWrite += u.cache_creation_input_tokens || 0;
  t.searches += u.server_tool_use?.web_search_requests || 0;
}

const estimate = t => t.input * PRICE.input + t.output * PRICE.output + t.cacheRead * PRICE.cacheRead + t.cacheWrite * PRICE.cacheWrite + t.searches * PRICE.search;

const isHttp = u => /^https?:\/\//i.test(String(u || ''));

// With eager input streaming the API does not validate tool input, so check it here.
function clean(input, paperIds) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.opportunities)) throw new Error('The radar returned an incomplete answer. Please run it again.');
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const opportunities = input.opportunities.filter(o => o && typeof o === 'object' && str(o.name)).map(o => ({
    type: TYPES.includes(o.type) ? o.type : 'other',
    name: str(o.name), organizer: str(o.organizer),
    url: isHttp(o.url) ? str(o.url) : '',
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(str(o.deadline)) ? str(o.deadline) : '',
    deadline_note: str(o.deadline_note), event_dates: str(o.event_dates), location: str(o.location),
    paper_ids: Array.isArray(o.paper_ids) ? o.paper_ids.filter(id => paperIds.has(id)) : [],
    fit: Math.min(10, Math.max(1, Math.round(Number(o.fit) || 5))),
    why: str(o.why), action: str(o.action),
  }));
  return { summary: str(input.summary), opportunities };
}

function friendlyError(Anthropic, e) {
  if (e?.name === 'AbortError' || e instanceof Anthropic.APIUserAbortError) return new Error('The radar was stopped.');
  if (e instanceof Anthropic.AuthenticationError) return new Error('Anthropic rejected the API key. Check it in Settings.');
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('This API key is not allowed to use this model or web search. Check your Anthropic Console settings.');
  if (e instanceof Anthropic.RateLimitError) return new Error('Anthropic rate limit reached. Wait a minute and try again.');
  if (e instanceof Anthropic.BadRequestError) return new Error(`Anthropic could not process the request: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) return new Error('Could not reach Anthropic. Check your connection.');
  if (e instanceof Anthropic.APIError) return new Error(`Anthropic returned an error (${e.status ?? 'unknown'}). Try again later.`);
  return e instanceof Error ? e : new Error(String(e));
}

export async function runRadar({ apiKey, profile, papers, today, onProgress, signal }) {
  const { default: Anthropic } = await import(SDK_URL);
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const paperIds = new Set(papers.map(p => p.sid));
  const messages = [{ role: 'user', content: buildPrompt(profile, papers, today) }];
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0 };
  let container = null; // web tools may start a container; later requests must reuse it
  try {
    for (let turn = 0; turn < 8; turn++) {
      const stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: 64000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'high' },
        system: SYSTEM,
        tools: [
          { type: 'web_search_20260318', name: 'web_search', max_uses: 12 },
          { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 8, max_content_tokens: 8000 },
          REPORT_TOOL,
        ],
        messages,
        ...(container ? { container } : {}),
      }, { signal });
      stream.on('contentBlock', b => {
        if (b.type !== 'server_tool_use') return;
        if (b.name === 'web_search' && b.input?.query) onProgress?.(`Searched: ${b.input.query}`);
        if (b.name === 'web_fetch' && b.input?.url) onProgress?.(`Read: ${b.input.url}`);
      });
      const msg = await stream.finalMessage();
      addUsage(usage, msg.usage);
      if (msg.container?.id) container = msg.container.id;
      if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request.');
      const call = msg.content.find(b => b.type === 'tool_use' && b.name === REPORT_TOOL.name);
      if (call) return { ...clean(call.input, paperIds), usage, cost: estimate(usage), model: msg.model };
      if (msg.stop_reason === 'max_tokens') throw new Error('The answer was too long and got cut off. Please run it again.');
      messages.push({ role: 'assistant', content: msg.content });
      // pause_turn: the server paused a long search turn; sending it back lets it continue.
      if (msg.stop_reason !== 'pause_turn') {
        messages.push({ role: 'user', content: 'Please call report_opportunities now with the opportunities you found.' });
      }
      onProgress?.('Still working…');
    }
    throw new Error('The radar did not finish. Please run it again.');
  } catch (e) {
    throw friendlyError(Anthropic, e);
  }
}
