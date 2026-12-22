'use strict';

const element = id => document.getElementById(id);
const account = { user: null, profile: null, recovering: false, version: 0 };
const siteReturnUrl = location.origin + location.pathname;
let supabaseClient;
let authBusy = false;

// Capture only status flags before the SDK consumes the return URL.
function readAuthReturn() {
  const params = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const has = key => params.has(key) || fragment.has(key);
  const failed = ['error', 'error_code', 'error_description'].some(has);
  const serverError = (fragment.get('error') || params.get('error')) === 'server_error';
  const expired = (fragment.get('error_code') || params.get('error_code')) === 'otp_expired';
  let provider = '';
  try {
    const pending = JSON.parse(sessionStorage.getItem('ma_auth_pending') || 'null');
    sessionStorage.removeItem('ma_auth_pending');
    if (pending && Date.now() - pending.at < 15 * 60 * 1000) provider = pending.provider;
  } catch { /* The callback can also open in a new browser tab. */ }
  return { present: failed || !!provider || has('code') || has('access_token'), failed, expired, serverError, provider };
}
let authReturn = readAuthReturn();

function accountName() {
  const meta = account.user?.user_metadata;
  return String(account.profile?.nickname || meta?.nickname || meta?.name || 'Игрок');
}

function openAccount() {
  showTab('profile');
  scrollToPanel(element('authPanel'));
}

function scrollToPanel(panel) {
  const offset = document.querySelector('header').getBoundingClientRect().height + 12;
  window.scrollTo({ top: window.scrollY + panel.getBoundingClientRect().top - offset, behavior: 'instant' });
}

function setAuthMethod(method) {
  const email = method === 'nick';
  element('nickAuthForm').classList.toggle('hidden', !email);
  element('googleAuthInfo').classList.toggle('hidden', email);
  element('authMethodNick').classList.toggle('primary', email);
  element('authMethodGoogle').classList.toggle('primary', !email);
  authStatus('');
}

function authStatus(message, isError = false) {
  element('authStatus').textContent = message;
  element('authStatus').dataset.error = String(isError);
  if (message && !element('profile').classList.contains('hidden')) {
    scrollToPanel(element('authPanel'));
  }
}

function showAccountState() {
  const signedIn = !!account.user;
  element('authHeading').textContent = account.recovering ? 'Установи новый пароль'
    : signedIn ? 'Вход выполнен · ' + accountName() : 'Вход и регистрация';
  element('authChoices').classList.toggle('hidden', signedIn);
  element('authSignOut').classList.toggle('hidden', !signedIn);
  element('recoveryPanel').classList.toggle('hidden', !account.recovering);
  element('sellLogin').classList.toggle('hidden', signedIn);
  element('publishCar').disabled = !signedIn || element('sellForm').dataset.busy === 'true';
  renderProfile();
}

function explainAuthError(error) {
  const messages = {
    invalid_credentials: 'Почта или пароль сайта не подошли. Если входил через Google или Telegram, выбери тот же способ. Для входа по почте нажми «Забыл пароль».',
    email_not_confirmed: 'Сначала подтверди почту по ссылке из письма.',
    over_email_send_rate_limit: 'Слишком много писем. Подожди и проверь папку «Спам».',
    over_request_rate_limit: 'Слишком много попыток. Попробуй немного позже.',
    same_password: 'Выбери пароль, который отличается от старого.',
    weak_password: 'Выбери более длинный пароль с буквами и цифрами.',
    email_address_invalid: 'Проверь адрес электронной почты.',
    user_already_exists: 'Попробуй войти или восстановить пароль.'
  };
  if (error?.message === 'Invalid login credentials') return messages.invalid_credentials;
  return messages[error?.code] || 'Не удалось выполнить запрос. Проверь интернет и повтори попытку.';
}

async function refreshSupabaseProfile() {
  const version = ++account.version;
  let user = null, failed = false;
  try {
    const result = await supabaseClient.auth.getUser();
    if (result.error && result.error.name !== 'AuthSessionMissingError') failed = true;
    if (!result.error && !result.data?.user?.is_anonymous) user = result.data?.user || null;
  } catch { failed = true; }
  if (account.version !== version) return;

  if (account.user?.id !== user?.id) {
    account.profile = null;
    element('authPassword').value = '';
    element('newSitePassword').value = '';
    if (!user) {
      element('authEmail').value = '';
      element('authNick').value = '';
    }
    authStatus('');
  }
  account.user = user;
  if (!user) account.recovering = false;
  showAccountState();

  if (authReturn.present) {
    const reply = authReturn;
    authReturn = { present: false };
    // Do this only after the SDK has finished parsing the callback.
    history.replaceState(null, '', location.pathname);
    if (reply.expired) authStatus('Ссылка устарела. Запроси новое письмо для входа или восстановления пароля.', true);
    else if (reply.failed || !user) {
      const via = reply.provider === 'google' ? ' через Google' : reply.provider === 'custom:telegram' ? ' через Telegram' : '';
      const hint = reply.serverError
        ? 'Сервис не подтвердил вход. Попробуй другой способ или восстанови пароль сайта по почте.'
        : 'Открой сайт в Chrome или Safari, подтверди вход и вернись в ту же вкладку. Если ошибка повторится, попробуй почту и пароль сайта.';
      authStatus('Вход' + via + ' не завершён. ' + hint, true);
    } else authStatus(account.recovering ? 'Введи новый пароль сайта.' : 'Ты вошёл в аккаунт.');
    openAccount();
  } else if (failed) authStatus('Не удалось проверить вход. Проверь соединение и обнови страницу.', true);
  if (!user) return;

  // A missing profile must not turn a verified session into a guest.
  try {
    const { data, error } = await supabaseClient.from('profiles')
      .select('nickname,balance').eq('id', user.id).maybeSingle();
    if (account.version !== version) return;
    if (error) throw error;
    account.profile = data;
    showAccountState();
  } catch {
    if (account.version === version && !account.recovering) authStatus('Вход выполнен. Данные профиля пока недоступны.', true);
  }
}

async function accountAction(action) {
  if (authBusy) return;
  if (!supabaseClient) return authStatus('Сервис входа не загрузился. Обнови страницу.', true);
  authBusy = true;
  try { await action(); }
  catch (error) { authStatus(explainAuthError(error), true); }
  finally { authBusy = false; }
}

function siteEmail() {
  const email = element('authEmail');
  if (email.validity.valid && email.value.trim()) return email.value.trim().toLowerCase();
  authStatus('Введи почту от аккаунта на сайте.', true);
  email.focus();
  return '';
}

function supabaseAuth(action) {
  return accountAction(async () => {
    const email = siteEmail();
    if (!email) return;
    const nickname = element('authNick').value.trim();
    const password = element('authPassword').value;
    const registering = action === 'register';
    if (!password) return authStatus('Введи пароль сайта.', true);
    if (registering && password.length < 8) return authStatus('Для регистрации нужно не менее 8 символов.', true);
    if (registering && !/^[\p{L}\p{N}_]{3,24}$/u.test(nickname)) return authStatus('Для регистрации укажи ник из 3–24 букв, цифр или знаков _.', true);
    authStatus(registering ? 'Создаём аккаунт…' : 'Выполняем вход…');
    const { data, error } = registering
      ? await supabaseClient.auth.signUp({ email, password, options: { data: { name: nickname, nickname }, emailRedirectTo: siteReturnUrl } })
      : await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    element('authPassword').value = '';
    if (!data.session) return authStatus('Проверь почту. Если аккаунт уже есть, войди прежним способом или нажми «Забыл пароль».');
    await refreshSupabaseProfile();
    if (account.user) scrollToPanel(element('authPanel'));
  });
}

function requestRecovery() {
  return accountAction(async () => {
    const email = siteEmail();
    if (!email) return;
    authStatus('Запрашиваем письмо…');
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: siteReturnUrl });
    if (error) throw error;
    authStatus('Если для этой почты доступно восстановление, придёт письмо. Открой ссылку из него и задай новый пароль сайта.');
  });
}

function saveNewPassword() {
  return accountAction(async () => {
    if (!account.recovering || !account.user) return;
    const password = element('newSitePassword').value;
    if (password.length < 8) return authStatus('Нужно не менее 8 символов.', true);
    const { error } = await supabaseClient.auth.updateUser({ password });
    if (error) throw error;
    element('newSitePassword').value = '';
    account.recovering = false;
    showAccountState();
    authStatus('Пароль сайта обновлён.');
  });
}

function startOAuth(provider) {
  return accountAction(async () => {
    if (window.self !== window.top) {
      window.open(siteReturnUrl + (provider === 'google' ? '?googleLogin=1' : '?telegramLogin=1'), '_blank', 'noopener');
      return;
    }
    authStatus(provider === 'google' ? 'Переходим к Google…' : 'Подтверди вход в Telegram и вернись в эту вкладку.');
    try { sessionStorage.setItem('ma_auth_pending', JSON.stringify({ provider, at: Date.now() })); } catch {}
    try {
      const { error } = await supabaseClient.auth.signInWithOAuth({ provider, options: { redirectTo: siteReturnUrl } });
      if (error) throw error;
    } catch (error) {
      try { sessionStorage.removeItem('ma_auth_pending'); } catch {}
      throw error;
    }
  });
}

function supabaseGoogleLogin() { return startOAuth('google'); }

function authSetupInfo(provider) {
  if (provider === 'Telegram') return startOAuth('custom:telegram');
  authStatus('Вход через ' + provider + ' пока не подключён.', true);
}

function supabaseLogout() {
  return accountAction(async () => {
    const { error } = await supabaseClient.auth.signOut({ scope: 'local' });
    if (error) throw error;
    await refreshSupabaseProfile();
    authStatus('Ты вышел из аккаунта на этом устройстве.');
  });
}

function initAccount() {
  element('authPassword').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      supabaseAuth('login');
    }
  });
  try {
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
    supabaseClient.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') account.recovering = true;
      if (['SIGNED_IN', 'SIGNED_OUT', 'PASSWORD_RECOVERY', 'USER_UPDATED'].includes(event)) {
        // Awaiting SDK requests inside the callback can block the auth lock.
        setTimeout(() => {
          refreshSupabaseProfile();
          if (event === 'PASSWORD_RECOVERY') openAccount();
        }, 0);
      }
    });
    const params = new URLSearchParams(location.search);
    if (!authReturn.present && (params.get('telegramLogin') === '1' || params.get('googleLogin') === '1')) {
      history.replaceState(null, '', location.pathname);
      openAccount();
      startOAuth(params.get('telegramLogin') === '1' ? 'custom:telegram' : 'google');
    }
    refreshSupabaseProfile();
  } catch {
    showAccountState();
    authStatus('Сервис входа не загрузился. Проверь соединение и обнови страницу.', true);
    if (authReturn.present) openAccount();
  }
}
