// Run with node tests/mobile-market.cjs. No network or real accounts are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('index.html');
const rows = [];
const tick = () => new Promise(resolve => setImmediate(resolve));

function mockSupabase() {
  let user = null, listener;
  const loggedIn = { id: 'test-seller', email: 'account@example.invalid', user_metadata: { name: 'Private name' } };
  const auth = {
    onAuthStateChange(fn) { listener = fn; },
    async getUser() { return { data: { user }, error: user ? null : { name: 'AuthSessionMissingError' } }; },
    async signInWithPassword({ password }) {
      if (password !== 'valid-test') return { error: { code: 'invalid_credentials' } };
      user = loggedIn;
      listener('SIGNED_IN', { user });
      return { data: { session: { user } } };
    },
    async signInWithOAuth(options) { window.providerRequest = options; return {}; },
    async signOut() { user = null; listener('SIGNED_OUT', null); return {}; },
    async resetPasswordForEmail(email, { redirectTo }) { window.resetUrl = redirectTo; return {}; },
    async updateUser({ password }) { if (!password) throw Error(); return {}; },
    async signUp() { return { data: { session: null } }; }
  };
  window.startRecovery = () => { user = loggedIn; listener('PASSWORD_RECOVERY', { user }); };
  if (location.hash.includes('test-success')) user = loggedIn;
  function from(table) {
    if (!['profiles', 'ma_car_listings'].includes(table)) throw Error('Unexpected table');
    let server = null;
    return {
      select(columns, options) {
        if (columns === '*' || columns.includes('seller_id')) throw Error('Private column requested');
        if (options?.head) return window.readCars(null, 0, 0);
        return this;
      },
      eq(key, value) { if (key === 'server') server = value; return this; },
      order() { return this; },
      async maybeSingle() { return { data: { nickname: 'Player', balance: 250 } }; },
      async range(start, end) {
        if (window.failRead) return { error: { code: 'TEST' } };
        return window.readCars(server, start, end + 1);
      },
      async insert(data) {
        if (!user || window.failWrite) return { error: { code: '42501' } };
        return window.saveCar(data);
      }
    };
  }
  window.supabase = { createClient: () => ({ auth, from }) };
}

function widget(classes = '') {
  const values = new Set(classes.split(' '));
  return {
    children: [], events: {}, textContent: '', innerHTML: '', value: '', dataset: {}, style: {},
    validity: { valid: true }, disabled: false, options: [],
    classList: {
      add(name) { values.add(name); },
      remove(name) { values.delete(name); },
      contains(name) { return values.has(name); },
      toggle(name, force) { if (force) values.add(name); else values.delete(name); }
    },
    append(item) { this.children.push(item); },
    add(item) { this.options.push(item); },
    getBoundingClientRect() { return { top: 0, height: 100 }; },
    addEventListener(event, fn) { this.events[event] = fn; },
    replaceChildren() { this.innerHTML = ''; },
    focus() {}
  };
}

function storage() {
  const values = new Map();
  return {
    getItem: name => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, String(value)),
    removeItem: name => values.delete(name)
  };
}

async function newSession(hash = '', legacy = []) {
  const nodes = {};
  for (const [tag, id] of html.matchAll(/<[^<>]*\bid="([^"]+)"[^<>]*>/g)) {
    nodes[id] = widget(tag.match(/class="([^"]+)"/)?.[1]);
  }
  const fields = {};
  const formMarkup = html.split('<form id="sellForm">')[1].split('</form>')[0];
  for (const [, name] of formMarkup.matchAll(/name="(\w+)"/g)) fields[name] = widget();
  const sale = nodes.sellForm;
  sale.elements = { namedItem: k => fields[k] };
  sale.reset = () => Object.values(fields).forEach(field => { field.value = ''; });
  nodes.viewPublished = widget();
  const localStorage = storage();
  localStorage.setItem('ma_listings', JSON.stringify(legacy));
  const root = 'https://market.test/';
  const state = {
    localStorage, sessionStorage: storage(), location: new URL(root + hash), URLSearchParams,
    scrollY: 0, scrollTo() {}, setTimeout: fn => setImmediate(fn),
    history: { replaceState() { state.location.hash = ''; } },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
    FormData: class { get(key) { return fields[key].value; } },
    document: {
      getElementById: id => nodes[id] || null, createElement: () => widget(),
      querySelector: () => widget()
    },
    async readCars(server, start, end) {
      const match = rows.filter(row => !server || row.server === server);
      return { data: match.slice(start, end), count: match.length };
    },
    async saveCar(car) {
      rows.unshift({ id: String(rows.length + 1), created_at: new Date().toISOString(), ...car });
      return { error: null };
    }
  };
  state.top = state.self = state.window = state;
  vm.createContext(state);
  // Parse each script independently and execute the real catalog, profile, auth and market code.
  for (const [, src, body] of html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)) {
    const script = src?.startsWith('https://') ? '(' + mockSupabase.toString() + ')()' : src ? read(src) : body;
    const compiled = new vm.Script(script, { filename: src || 'index.html' });
    if (!script.trim().startsWith('(function()')) compiled.runInContext(state);
  }
  // Skip file decoding in the mocked DOM.
  state.profileImageData = async () => 'data:image/jpeg;base64,/9j/AAAA';
  await tick();
  return { state, nodes, fields, submit: () => sale.events.submit({ preventDefault() {} }) };
}

async function run() {
  const blocked = await newSession('#error=server_error&error_description=private');
  assert.match(blocked.nodes.authStatus.textContent, /не завершён/);
  assert.equal(blocked.state.location.hash, '');
  assert.equal(blocked.nodes.profile.classList.contains('hidden'), false);
  await blocked.state.supabaseGoogleLogin();
  assert.equal(blocked.state.providerRequest.provider, 'google');
  assert.equal(blocked.state.providerRequest.options.redirectTo, 'https://market.test/');
  await blocked.state.authSetupInfo('Telegram');
  assert.equal(blocked.state.providerRequest.provider, 'custom:telegram');
  const { state: seller, nodes, fields, submit } = await newSession('#access_token=test-success');
  assert.equal(nodes.authChoices.classList.contains('hidden'), true);
  assert.equal(nodes.authSignOut.classList.contains('hidden'), false);
  await seller.supabaseLogout();
  await tick();
  nodes.authEmail.value = 'account@example.invalid';
  nodes.authPassword.value = 'wrong';
  await seller.supabaseAuth('login');
  assert.match(nodes.authStatus.textContent, /не подошли/);
  await seller.requestRecovery();
  assert.equal(seller.resetUrl, 'https://market.test/');
  seller.startRecovery();
  await tick();
  assert.equal(nodes.recoveryPanel.classList.contains('hidden'), false);
  nodes.newSitePassword.value = 'valid-test';
  await seller.saveNewPassword();
  assert.equal(nodes.recoveryPanel.classList.contains('hidden'), true);
  await seller.supabaseLogout();
  await tick();
  nodes.authEmail.value = 'account@example.invalid';
  nodes.authPassword.value = 'valid-test';
  await seller.supabaseAuth('login');
  await tick();
  seller.showTab('catalog');
  seller.showTab('profile');
  assert.equal(nodes.profileName.textContent, 'Player');
  assert.equal(nodes.mkBalance.textContent, '250');
  const guest = await newSession();
  assert.equal(guest.nodes.publishCar.disabled, true);
  await guest.submit();
  assert.equal(rows.length, 0);
  await guest.state.renderListings();
  assert.match(guest.nodes.marketStatus.textContent, /Пока нет/);
  seller.showTab('sell');
  const example = {
    name: 'Test Car', server: '7', pts: '2', price: '200000', condition: 'Идеальное',
    contact: 'Game_nick', tuning: '<b>sport</b>', carphoto: { size: 4000, type: 'image/png' }
  };
  for (const [name, value] of Object.entries(example)) fields[name].value = value;
  seller.failWrite = true;
  await submit();
  assert.equal(nodes.sellStatus.dataset.error, 'true');
  assert.equal(fields.name.value, 'Test Car');
  assert.equal(rows.length, 0);
  seller.failWrite = false;
  await Promise.all([submit(), submit()]);
  assert.equal(rows.length, 1);
  assert.equal(nodes.estimate.classList.contains('hidden'), false);
  assert.deepEqual(Object.keys(rows[0]).sort(), 'id created_at name server price pts mileage condition tuning contact photo'.split(' ').sort());
  assert.ok(!JSON.stringify(rows[0]).includes('account@example.invalid'));
  assert.equal(seller.localStorage.getItem('ma_listings'), '[]');
  await guest.state.renderListings();
  assert.match(guest.nodes.listings.innerHTML, /Test Car/);
  assert.match(guest.nodes.listings.innerHTML, /Game_nick/);
  assert.match(guest.nodes.listings.innerHTML, /&lt;b&gt;sport&lt;\/b&gt;/);
  assert.equal(guest.nodes.listingCount.textContent, '1');
  guest.nodes.serverFilter.value = '1';
  await guest.state.renderListings();
  assert.match(guest.nodes.marketStatus.textContent, /На этом сервере/);
  guest.nodes.serverFilter.value = '7';
  await guest.state.renderListings();
  assert.match(guest.nodes.listings.innerHTML, /Test Car/);
  guest.state.failRead = true;
  await guest.state.renderListings();
  assert.equal(guest.nodes.marketStatus.dataset.error, 'true');
  const old = await newSession('', [{ name: 'Private car', server: '1', price: 250, pts: 1, contact: 'old', phone: 'secret' }]);
  old.nodes.legacyRows.children[0].children[0].events.click();
  assert.equal(old.fields.name.value, 'Private car');
  assert.equal(old.fields.contact.value, '');
  assert.equal(rows.length, 1);
  console.log('PASS: auth returns, password recovery, seller, independent guest, filters, errors, legacy drafts');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
