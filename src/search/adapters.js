// Declarative search adapters. One is picked by the tools a server offers, never by its hostname, so this file names no
// private app, and a new server that offers the same tools works at once.
//
// adapter: { id, requires: [tool, ...], words, detail?, calls: [call, ...], forEach? }
//   detail   tools an agent can use to open a record, first one the server has
//   forEach  { tool, items, id, arg }: run every call once per row of another tool
// A call with `instead: [tool, ...]` is a server's own search over everything those tools return. When the server has it, it
// takes the place of their calls, so one request does the work of many. Servers without it keep using the others.
//   types, typeFrom   the kinds it returns, and the field that says which one a row is
//   specific          leave out broad words such as "cost": the source behind it is large
//   loose             kinds that stay even when no word is visible in them (the source matched a field it does not return)
//   gap               the answer's field that names what could not be searched
// call: { tool, type, mode, args?, query?, after?, before?, items, map, link?, parse?, words?, phrase?, max?, strict?, echo? }
//   mode     'terms': the source matches one substring per call, so the most specific words are sent separately
//            'local': the whole (small) list is fetched once and matched here
//   query, after, before   the tool's argument names
//   items    where the rows are: 'a|b' takes the first that is a list, '' is the answer itself, '*' looks for one
//   map      'a|b' takes the first with a value, 'a[].b' joins a list, '^a' reads the answer's root, 'Label: a' adds a label
//   link     '/path/{field}' on the source app, or an https:// template. Without one the app has no page for a record
//   max      how many queries to send (3 if not given). strict: drop rows that contain none of the words
//   echo     the source also matches fields it does not return (serial, order number), so its identifier hits are exact

export const TYPES = [
  'transaction', 'email', 'task', 'service', 'watch', 'maintenance', 'asset', 'purchase', 'document', 'subscription',
  'exercise', 'workout', 'food', 'grocery', 'account', 'recurring', 'rule', 'budget', 'goal', 'finding', 'gym', 'meal', 'cart',
  'claim', 'fuel', 'holding', 'eaten', 'price', 'device', 'group', 'schedule', 'activity', 'other',
];

/** The shape the owner's own search tools answer in. */
const SEARCH_ROW = { id: 'id', title: 'title', date: 'date', amount: 'amount', text: ['text', 'status'] };
const ownSearch = (tool, type, extra = {}) => ({
  tool, type, mode: 'terms', query: 'query', args: { limit: 50 }, items: 'results', strict: true, map: SEARCH_ROW, link: '/', words: '', instead: [], ...extra,
});
const DATES = { after: 'after', before: 'before' };

export const ADAPTERS = [
  {
    id: 'transactions',
    requires: ['search_transactions'],
    words: '',
    slow: true,
    detail: ['get_transaction_details'],
    calls: [
      ownSearch('search_monarch', 'transaction', {
        ...DATES, types: ['transaction', 'account', 'recurring', 'rule', 'holding'], typeFrom: 'type', specific: true, loose: ['transaction'], gap: 'not_searched',
        instead: ['search_transactions', 'get_accounts', 'get_recurring_transactions', 'get_transaction_rules'],
        words: 'transaction charge cost spend payment paid account balance bank card loan recurring bill subscription due rule holding investment',
        links: {
          transaction: 'https://app.monarch.com/transactions/{id}', account: 'https://app.monarch.com/accounts/details/{id}', recurring: 'https://app.monarch.com/recurring',
          rule: 'https://app.monarch.com/', holding: 'https://app.monarch.com/',
        },
      }),
      {
        tool: 'search_transactions', type: 'transaction', words: 'transaction charge cost spend payment paid', mode: 'terms', query: 'search', after: 'start_date', before: 'end_date',
        args: { limit: 40 }, items: '|transactions|results',
        map: { id: 'id', title: 'merchant|original_name', date: 'date', amount: 'amount', context: 'category', text: ['category', 'account', 'notes', 'tags[].name'] },
        link: 'https://app.monarch.com/transactions/{id}',
      },
      {
        tool: 'get_accounts', type: 'account', mode: 'local', items: '|accounts', words: 'account balance bank card loan',
        map: { id: 'id', title: 'name', amount: 'balance', context: 'institution', text: ['institution', 'type', 'Owner: owned_by_user', 'Sync: sync.state'] },
        link: 'https://app.monarch.com/accounts/details/{id}',
      },
      {
        // The current month only, which is what the tool gives when no dates are passed
        tool: 'get_recurring_transactions', type: 'recurring', mode: 'local', items: '|data', words: 'recurring bill subscription payment due',
        map: { id: 'stream.id', title: 'stream.name|stream.merchant', date: 'date', amount: 'amount', context: 'category', text: ['category', 'account', 'stream.frequency'] },
        link: 'https://app.monarch.com/recurring',
      },
      {
        tool: 'get_transaction_rules', type: 'rule', mode: 'local', items: '|rules', words: 'rule categorize',
        map: {
          id: 'id', title: 'merchant_criteria[].value|merchant_name_criteria[].value|original_statement_criteria[].value', date: 'last_applied_at',
          text: ['Category: set_category_action.name', 'Rename to: set_merchant_action.name', 'Tags: add_tags_action[].name'],
        },
        link: 'https://app.monarch.com/',
      },
      {
        tool: 'get_budgets', type: 'budget', mode: 'local', items: '|budgets', words: 'budget planned left remaining', when: /\bbudget/i,
        map: { id: 'id', title: 'name', date: 'month', amount: 'planned', context: 'category_group', text: ['category_group', 'Spent: actual', 'Left: remaining'] },
        link: 'https://app.monarch.com/',
      },
      {
        tool: 'get_goals', type: 'goal', mode: 'local', items: 'goals', words: 'goal savings', when: /\b(goal|saving)/i,
        map: { id: 'id', title: 'name', date: 'target_date', amount: 'target_amount', text: ['status', 'Saved: current_balance', 'Percent: progress_percent'] },
        link: 'https://app.monarch.com/',
      },
    ],
  },
  {
    id: 'mail',
    requires: ['search_messages'],
    words: 'email mail message',
    detail: ['read_message'],
    calls: [
      {
        tool: 'search_messages', type: 'email', mode: 'terms', query: 'query', args: { limit: 20 }, items: '*',
        map: {
          id: 'id|message_id|entry_id|uid', title: 'subject|title', date: 'date|received|received_at|received_time|sent_at',
          context: 'from|sender|sender_name|sender_email', text: ['from|sender|sender_name|sender_email', 'snippet|preview|body_preview|body', 'account', 'folder'],
        },
      },
    ],
  },
  {
    id: 'tasks',
    requires: ['find-tasks', 'find-projects'],
    words: 'task todo reminder',
    detail: ['fetch-object'],
    calls: [
      {
        tool: 'find-tasks', type: 'task', mode: 'terms', query: 'searchText', args: { limit: 30, responsibleUserFiltering: 'all' }, items: 'tasks',
        map: { id: 'id', title: 'content', date: 'dueDate', text: ['description', 'labels[]'] },
        link: 'https://app.todoist.com/app/task/{id}',
      },
    ],
  },
  {
    id: 'vehicles',
    requires: ['list_vehicles', 'list_service_history'],
    words: 'car vehicle auto',
    forEach: { tool: 'list_vehicles', items: 'vehicles', id: 'id', arg: 'vehicleId' },
    calls: [
      ownSearch('search_vehicles', 'service', {
        ...DATES, types: ['service', 'watch', 'maintenance', 'fuel'], typeFrom: 'type',
        instead: ['list_vehicles', 'list_service_history', 'list_watch_items', 'list_maintenance_rules'],
        words: 'service repair maintenance cost price shop watch issue problem interval schedule fuel gas mpg',
      }),
      {
        tool: 'list_service_history', type: 'service', mode: 'local', args: { limit: 200 }, items: 'entries', words: 'service repair maintenance cost price shop',
        map: { id: 'id', title: 'task', date: 'serviceDate', amount: 'costDollars', context: '^vehicleName', text: ['^vehicleName', 'shop', 'comments'] },
        link: '/',
      },
      {
        tool: 'list_watch_items', type: 'watch', mode: 'local', items: 'items', words: 'watch issue problem',
        map: { id: 'id', title: 'title', date: 'firstNotedDate', context: '^vehicleName', text: ['^vehicleName', 'status', 'notes'] },
        link: '/',
      },
      {
        tool: 'list_maintenance_rules', type: 'maintenance', mode: 'local', items: 'rules', words: 'maintenance interval schedule service',
        map: { id: 'id', title: 'label', context: '^vehicleName', text: ['^vehicleName', 'description', 'officialSource'] },
        link: '/',
      },
    ],
  },
  {
    id: 'home-assets',
    requires: ['list_assets', 'list_service_history'],
    words: 'home house',
    detail: ['get_asset'],
    calls: [
      {
        tool: 'list_assets', type: 'asset', mode: 'local', args: { include_archived: true }, items: '|assets', words: 'warranty manual model serial appliance',
        map: {
          id: 'id', title: 'name', date: 'install_date', context: 'room',
          text: ['room', 'manufacturer', 'model', 'Serial: serial', 'Warranty until: warranty_until', 'warranty_notes', 'Next due: next_due|next_due.date', 'notes'],
        },
        link: '/assets/{id}',
      },
      {
        tool: 'list_service_history', type: 'service', mode: 'local', args: { limit: 200 }, items: 'entries', words: 'service repair maintenance cost price',
        map: { id: 'id', title: 'task', date: 'service_date', cents: 'cost_cents', context: 'asset_name|asset_id', text: ['asset_name|asset_id', 'provider', 'comments'] },
        link: '/assets/{asset_id}',
      },
      {
        tool: 'list_watch_items', type: 'watch', mode: 'local', items: '|items', words: 'watch issue problem',
        map: { id: 'id', title: 'title', date: 'first_noted_date', context: 'asset_name|asset_id', text: ['asset_name|asset_id', 'status', 'notes'] },
        link: '/assets/{asset_id}',
      },
      {
        tool: 'list_maintenance_rules', type: 'maintenance', mode: 'local', items: '|rules', words: 'maintenance interval schedule service',
        map: { id: 'id', title: 'title', date: 'next_due', context: 'asset_name|asset_id', text: ['asset_name|asset_id', 'status', 'Last done: last_done', 'notes'] },
        link: '/assets/{asset_id}',
      },
    ],
  },
  {
    id: 'purchases',
    requires: ['list_items', 'get_claim_packet'],
    words: '',
    detail: ['get_item'],
    calls: [
      {
        tool: 'list_items', type: 'purchase', words: 'warranty purchase coverage return claim cost', mode: 'local', query: 'query', echo: true, args: { limit: 200 }, items: 'items',
        map: { id: 'id', title: 'name', date: 'purchaseDate', amount: 'totalUsd', context: 'brand', text: ['brand', 'model', 'merchantName', 'status', 'coverageLayers[].label', 'Covered until: coverageLayers[].endDate'] },
        link: '/',
      },
      {
        tool: 'get_action_queue', type: 'claim', mode: 'local', items: ['openClaims', 'awaitingRefund'], words: 'claim refund return open waiting',
        map: {
          id: 'itemId', title: 'itemName', date: 'openedDate|activeClaim.openedDate', amount: 'refundExpectedUsd', context: 'merchantName',
          text: ['merchantName', 'Days waiting: daysWaiting', 'RMA: activeClaim.rmaNumber', 'Tracking: activeClaim.carrierTracking', 'activeClaim.notes'],
        },
        link: '/',
      },
    ],
  },
  {
    id: 'recurring',
    requires: ['search', 'list_series'],
    words: 'subscription recurring renewal bill cost',
    detail: ['get_series'],
    calls: [
      {
        tool: 'list_series', type: 'subscription', mode: 'local', items: '|series|items',
        map: { id: 'id', title: 'display_name|merchant_key', date: 'last_seen', amount: 'expected_amount', context: 'category_inferred', text: ['category_inferred', 'cadence', 'status', 'Next: next_expected_date', 'notes', 'owner_tag'] },
        link: '/',
      },
      {
        tool: 'findings', type: 'finding', mode: 'local', items: '|findings', words: 'finding alert problem increase duplicate overdue',
        map: { id: 'id', title: 'title', date: 'created_at', text: ['summary', 'type', 'suggested_action'] },
        link: '/',
      },
    ],
  },
  {
    id: 'workouts',
    requires: ['list_exercises', 'list_sessions'],
    words: 'gym lift',
    detail: ['get_session', 'get_exercise_history'],
    calls: [
      ownSearch('search_workouts', 'workout', {
        ...DATES, types: ['exercise', 'workout', 'gym'], typeFrom: 'type', instead: ['list_exercises', 'list_sessions', 'list_gyms'], words: 'exercise weight workout session equipment',
      }),
      {
        tool: 'list_exercises', type: 'exercise', mode: 'local', args: { include_archived: true }, items: 'exercises', words: 'exercise weight',
        map: { id: 'id', title: 'name', context: 'machine', text: ['machine', 'groups[]', 'Best (lb): best_weight_lb', 'notes'] },
        link: '/',
      },
      {
        tool: 'list_sessions', type: 'workout', mode: 'local', after: 'from', before: 'to', args: { limit: 100 }, items: 'sessions', words: 'workout session',
        map: { id: 'id', title: 'category', date: 'date', text: ['session_note', 'exercises[].name', 'exercises[].note'] },
        link: '/',
      },
      {
        tool: 'list_gyms', type: 'gym', mode: 'local', items: 'gyms', words: 'gym equipment',
        map: { id: 'id', title: 'name', text: ['notes', 'Equipment: equipment[].name', 'equipment[].notes'] },
        link: '/',
      },
    ],
  },
  {
    id: 'foods',
    requires: ['search_foods'],
    words: 'food calories nutrition protein',
    detail: ['get_food'],
    calls: [
      ownSearch('search_food_log', 'eaten', { ...DATES, gap: 'note', words: 'eat eaten ate log meal' }),
      {
        // Plain text. Only the app's own foods count: public food-database hits are not the owner's records.
        tool: 'search_foods', type: 'food', mode: 'terms', phrase: true, max: 1, strict: true, query: 'query',
        parse: { from: 'Held here:', until: '\n\n', line: /^(?<title>.+?) — id (?<id>[0-9a-f-]{36}) — (?<text>[^;]+)/i },
        map: { id: 'id', title: 'title', text: ['text'] },
        link: '/foods/{id}/edit',
      },
      {
        tool: 'list_saved_meals', type: 'meal', mode: 'local', words: 'meal saved favorite',
        parse: { split: '\n\n', line: /^(?<title>.+?) — id (?<id>[0-9a-f-]{36}): (?<text>[\s\S]+)/i },
        map: { id: 'id', title: 'title', text: ['text'] },
        link: '/',
      },
    ],
  },
  {
    id: 'documents',
    requires: ['find_documents'],
    words: 'document file list spreadsheet',
    slow: true,
    detail: ['read_document'],
    calls: [
      {
        // One call is enough: it takes every word and falls back to files with some of them
        tool: 'find_documents', type: 'document', mode: 'terms', phrase: true, max: 1, query: 'query', args: { limit: 15 }, items: 'documents',
        map: { id: 'path', title: 'path', date: 'modified', text: ['stored'] },
      },
      {
        // Text inside files, only when a file has every word. Without that, "some words" would match almost anything.
        tool: 'find_documents', type: 'document', mode: 'terms', phrase: true, max: 1, query: 'query', args: { limit: 15, search_inside: true }, items: 'documents',
        only: (root) => root?.match === 'all words',
        note: 'all words found in the file or its name',
        map: { id: 'path', title: 'path', date: 'modified', text: ['stored'] },
      },
    ],
  },
  {
    id: 'groceries',
    requires: ['list_items', 'get_cart_plan'],
    words: 'grocery groceries price food',
    detail: ['get_item'],
    calls: [
      ownSearch('search_prices', 'price', { ...DATES, words: 'history cost cheapest' }),
      {
        tool: 'list_items', type: 'grocery', mode: 'local', args: { include_inactive: true }, items: 'items',
        map: { id: 'id', title: 'name', context: 'category', text: ['category', 'notes', 'options[].store', 'Listing: options[].listing_id'] },
        link: '/',
      },
      {
        tool: 'get_cart_plan', type: 'cart', mode: 'local', items: 'lines', words: 'cart plan order',
        map: { id: 'option_id|item_id', title: 'name', amount: 'line_subtotal', context: 'store', text: ['store', 'label', 'Quantity: qty'] },
        link: '/',
      },
    ],
  },
  {
    id: 'network',
    requires: ['list_devices', 'list_groups', 'list_schedules'],
    words: 'wifi network internet',
    calls: [
      ownSearch('search_network', 'device', {
        types: ['device', 'group', 'schedule', 'activity'], typeFrom: 'type', instead: ['list_devices', 'list_groups', 'list_schedules', 'get_audit_log'],
        words: 'device group schedule pause bedtime activity log history',
      }),
      {
        tool: 'list_devices', type: 'device', mode: 'local', items: 'devices', words: 'device',
        map: { id: 'id', title: 'name', date: 'last_seen', context: 'vendor', text: ['hostname', 'vendor', 'last_ip|ip', 'mac', 'Groups: groups[]', 'reason'] },
        link: '/',
      },
      {
        tool: 'list_groups', type: 'group', mode: 'local', items: 'groups', words: 'group',
        map: { id: 'id', title: 'name', text: ['Members: members[].name', 'reason'] },
        link: '/',
      },
      {
        tool: 'list_schedules', type: 'schedule', mode: 'local', items: 'schedules', words: 'schedule pause bedtime',
        map: { id: 'id', title: 'name', text: ['target_name', 'days', 'From: start_local', 'To: end_local'] },
        link: '/',
      },
      {
        tool: 'get_audit_log', type: 'activity', mode: 'local', args: { limit: 200 }, items: 'entries', words: 'activity log history',
        map: { id: 'id', title: 'action', date: 'ts', context: 'actor', text: ['actor', 'detail'] },
        link: '/',
      },
    ],
  },
];

/** Hosted MCP servers outside the owner's zone, which DNS cannot discover. */
export const EXTERNAL_SOURCES = [
  { sub: 'todoist', name: 'Todoist', host: 'ai.todoist.net', url: 'https://ai.todoist.net/mcp', home: 'https://app.todoist.com', external: true },
];

const QUERY_KEYS = ['query', 'q', 'search', 'searchtext', 'search_text', 'text', 'keyword', 'keywords', 'term'];
/** Read tools whose names do not start with a reading word. */
const READ_EXACT = new Set(['findings']);
const READ_NAME = /^(search|find|list|get|lookup|query|read)([-_]|$)/i;

/** The read-only gate. Every call goes through it, including the tools named above. */
export function isReadTool(tool) {
  const name = String(tool?.name ?? '').replace(/([a-z])([A-Z])/g, '$1_$2');
  const a = tool?.annotations ?? {};
  return (READ_NAME.test(name) || READ_EXACT.has(name)) && a.readOnlyHint !== false;
}

function queryKeyOf(tool) {
  const props = tool.inputSchema?.properties ?? {};
  const isString = (p) => [p?.type].flat().includes('string') || (p?.anyOf ?? []).some((x) => x?.type === 'string');
  return Object.keys(props).find((k) => QUERY_KEYS.includes(k.toLowerCase()) && isString(props[k]));
}

/** The owner's own search tools. They match any word, so the whole phrase in one call finds what one call per word would. */
const ANY_WORD = new Set(['search_items', 'search_backups', 'search_games']);

/** For a server nobody has written an adapter for: its read-only tools that take a text query. */
export function genericAdapter(tools) {
  const rank = (t) => (/search/i.test(t.name) ? 0 : /find|lookup|query/i.test(t.name) ? 1 : 2);
  const calls = tools
    .filter(isReadTool)
    .map((tool) => ({ tool, key: queryKeyOf(tool) }))
    .filter(({ tool, key }) => key && (tool.inputSchema.required ?? []).every((r) => r === key))
    .sort((a, b) => rank(a.tool) - rank(b.tool))
    .slice(0, 2)
    .map(({ tool, key }) => ({
      tool: tool.name, type: 'other', mode: 'terms', query: key, items: '*',
      ...(ANY_WORD.has(tool.name) ? { phrase: true, max: 1 } : {}),
      args: tool.inputSchema.properties.limit ? { limit: 20 } : {},
      map: {
        id: 'id|uuid|key|path|url',
        title: 'title|name|display_name|displayName|subject|label|question|prompt|content|hostname|path|summary',
        date: 'date|created_at|createdAt|updated_at|updatedAt|modified|last_seen|lastSeen',
        text: ['description|snippet|summary|notes|answer|text', 'status|state', 'category|type', 'vendor', 'ip|ip_address', 'mac|mac_address'],
      },
      link: '/', linkField: 'url',
    }));
  return calls.length ? { id: 'generic', words: '', calls } : null;
}

/** tools/list -> the adapter to use, or null when the server has nothing to search. */
export function pickAdapter(tools) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const usable = (name) => byName.has(name) && isReadTool(byName.get(name));
  const written = ADAPTERS.find((a) => a.requires.every(usable));
  if (!written) return genericAdapter(tools);
  return {
    ...written,
    calls: written.calls.filter((c) => usable(c.tool)),
    detail: written.detail?.find((name) => byName.has(name)) ?? null,
  };
}
