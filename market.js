'use strict';

const carMarket = 'ma_car_listings';
// Keep in sync with column-level SELECT in supabase/car_market.sql.
const carFields = 'id,created_at,name,server,price,pts,mileage,condition,tuning,contact,photo';
const pageSize = 10;
const saleForm = element('sellForm');
let pageNumber = 0;
let marketRequest = 0;
let countRequest = 0;

function marketStatus(message, failed = false) {
  element('marketStatus').textContent = message;
  element('marketStatus').dataset.error = String(failed);
}

async function refreshListingCount() {
  const request = ++countRequest;
  try {
    const { count, error } = await supabaseClient.from(carMarket).select('id', { head: true, count: 'exact' });
    if (error || count == null) throw error;
    if (request === countRequest) element('listingCount').textContent = String(count);
  } catch {
    if (request === countRequest) element('listingCount').textContent = '—';
  }
}

function listingCard(row, page) {
  const { value, source } = estimateMarketPrice(row, page);
  const photo = /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(row.photo) ? row.photo : '';
  const published = new Date(row.created_at).toLocaleString('ru-RU');
  return `<article class="panel listing">
    <div class="photo">${photo ? `<img loading="lazy" src="${esc(photo)}" alt="Фото автомобиля">` : 'Без фото'}</div>
    <div>
      <b>${esc(row.name)}</b>
      <div class="muted">Сервер ${esc(row.server)} · Владельцев по ПТС ${esc(row.pts)} · ${esc(row.condition)}</div>
      <div class="muted">${esc(row.mileage || 'Пробег не указан')}</div>
      <div class="muted">${esc(row.tuning || 'Без описания тюнинга')}</div>
      <details><summary>Профиль автомобиля</summary>
        ${photo ? `<img loading="lazy" src="${esc(photo)}" alt="Фото авто" style="max-width:100%;max-height:320px">` : ''}
        <p>Примерная цена на рынке</p>
        <b>${money(Math.round(value * .9))} – ${money(Math.round(value * 1.1))}</b>
        <p class="muted">${esc(source)}</p>
      </details>
    </div>
    <div class="pricebox">
      <div class="price">${money(row.price)}</div>
      <small>Цена продавца</small><br>
      <small>Контакт в игре или Discord · ${esc(row.contact || 'Не указан')}</small><br>
      <small class="muted">${esc(published)}</small>
    </div>
  </article>`;
}

async function renderListings(page = 0) {
  const request = ++marketRequest;
  const server = filter.value;
  const start = page * pageSize;
  element('listings').replaceChildren();
  element('marketControls').classList.add('hidden');
  marketStatus('Загружаем объявления…');
  try {
    let query = supabaseClient.from(carMarket).select(carFields, { count: 'exact' });
    if (server) query = query.eq('server', Number(server));
    const { data, error, count } = await query.order('created_at', { ascending: false })
      .order('id', { ascending: false }).range(start, start + pageSize - 1);
    if (request !== marketRequest) return;
    if (error || !Array.isArray(data) || count == null) throw error;
    if (!server) {
      countRequest++;
      element('listingCount').textContent = String(count);
    }
    pageNumber = page;
    element('listings').innerHTML = data.map(row => listingCard(row, data)).join('');
    marketStatus(data.length ? '' : server ? 'На этом сервере пока нет объявлений.' : 'Пока нет объявлений. Добавь первое!');
    element('marketControls').classList.toggle('hidden', count <= pageSize);
    element('marketPage').textContent = (page + 1) + ' / ' + Math.ceil(count / pageSize);
    element('marketPrev').disabled = page === 0;
    element('marketNext').disabled = start + data.length >= count;
  } catch {
    if (request === marketRequest) marketStatus('Не удалось получить объявления. Проверь интернет и нажми «Обновить».', true);
  }
}

// Never upload legacy localStorage records, contact details or files in the background.
function offerOldCars() {
  let records;
  try { records = JSON.parse(localStorage.getItem('ma_listings') || '[]'); } catch { return; }
  if (!Array.isArray(records)) return;
  for (const record of records) {
    if (!record || typeof record.name !== 'string') continue;
    const row = document.createElement('p');
    row.textContent = record.name + ' · Сервер ' + record.server + ' · ' + money(record.price) + ' ';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.textContent = 'Перенести в форму';
    restore.addEventListener('click', () => {
      if (saleForm.dataset.busy === 'true') return;
      saleForm.reset();
      for (const key of ['name', 'server', 'price', 'pts', 'mileage', 'condition', 'tuning']) {
        if (record[key] != null) saleForm.elements.namedItem(key).value = String(record[key]);
      }
      element('estimate').classList.add('hidden');
      sellStatus('Проверь данные и добавь игровой контакт. Объявление ещё не опубликовано.');
      showTab('sell');
      scrollToPanel(element('sell'));
    });
    row.append(restore);
    element('legacyRows').append(row);
    element('legacyCars').classList.remove('hidden');
  }
}

function sellStatus(message, failed = false) {
  element('sellStatus').textContent = message;
  element('sellStatus').dataset.error = String(failed);
}

async function carPicture(file) {
  if (!file?.size) return null;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) return '';
  // Re-encode the public image and discard original file metadata.
  for (const side of [800, 480, 320]) {
    const data = await profileImageData(file, side, side, .74);
    if (data && data.length <= 160000 && data.startsWith('data:image/jpeg;base64,/9j/')) return data;
  }
  return '';
}

function rewardPicture() {
  try {
    const balance = Number(localStorage.getItem('ma_mk_balance') || 0);
    const history = getMkHistory();
    history.unshift({ title: 'Награда за добавление фото автомобиля', amount: 50, date: new Date().toLocaleString('ru-RU') });
    localStorage.setItem('ma_mk_history', JSON.stringify(history.slice(0, 100)));
    localStorage.setItem('ma_mk_balance', String(balance + 50));
    return true;
  } catch { return false; }
}

async function publishCar(event) {
  event.preventDefault();
  if (saleForm.dataset.busy === 'true') return;
  const seller = account.user?.id;
  if (!seller) return openAccount();
  saleForm.dataset.busy = 'true';
  element('publishCar').disabled = true;
  element('estimate').classList.add('hidden');
  sellStatus('Проверяем данные…');
  const fd = new FormData(saleForm);
  const field = key => String(fd.get(key) || '').trim();
  const car = {
    name: field('name'), server: Number(field('server')), price: Number(field('price')), pts: Number(field('pts')),
    mileage: field('mileage'), condition: field('condition'), tuning: field('tuning'), contact: field('contact')
  };
  try {
    if (!car.name) return sellStatus('Укажи название машины.', true);
    car.photo = await carPicture(fd.get('carphoto'));
    if (car.photo === '') return sellStatus('Не удалось открыть фото. Выбери JPEG, PNG или WebP до 10 МБ.', true);
    const check = await supabaseClient.auth.getUser();
    if (check.error || check.data?.user?.id !== seller || account.user?.id !== seller || check.data.user.is_anonymous) {
      await refreshSupabaseProfile();
      return sellStatus('Вход изменился или истёк. Проверь аккаунт и попробуй снова.', true);
    }
    sellStatus('Публикуем объявление…');
    const { error } = await supabaseClient.from(carMarket).insert(car);
    if (error) throw error;
  } catch {
    return sellStatus('Не удалось подтвердить публикацию. Данные в форме сохранены. Проверь Б/У-рынок перед повтором.', true);
  } finally {
    saleForm.dataset.busy = 'false';
    element('publishCar').disabled = !account.user;
  }

  // Local demo rewards and follow-up reads cannot invalidate a successful insert.
  saleForm.reset();
  sellStatus('');
  filter.value = '';
  const reward = car.photo && rewardPicture();
  const estimate = estimateMarketPrice(car, []);
  const result = element('estimate');
  result.innerHTML = `<h3>Объявление опубликовано для всех</h3>
    <p>Сервер ${esc(car.server)} · Предварительная оценка ${money(estimate.value)}</p>
    ${reward ? '<p>+50 МК на локальный баланс этого браузера.</p>' : ''}
    <button type="button" class="primary" id="viewPublished">Перейти на Б/У-рынок</button>`;
  element('viewPublished').onclick = () => { showTab('market'); scrollToPanel(element('market')); };
  result.classList.remove('hidden');
  marketRequest++;
  refreshListingCount();
  if (!element('market').classList.contains('hidden')) renderListings();
  if (!element('sell').classList.contains('hidden')) scrollToPanel(result);
}

function initMarket() {
  saleForm.addEventListener('submit', publishCar);
  for (const [id, delta] of [['marketPrev', -1], ['marketNext', 1]]) {
    element(id).onclick = () => { renderListings(pageNumber + delta); scrollToPanel(element('market')); };
  }
  offerOldCars();
  refreshListingCount();
}
