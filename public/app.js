const screen = document.getElementById('screen');
const countLabel = document.getElementById('count');
let state = null;
let busy = false;
let socket = null;
let reconnectDelay = 500;

async function request(path, data) {
  const response = await fetch(path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    cache: 'no-store'
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'نەشیا داخوازیێ جێبەجێ بکەت.');
  return result;
}
function safe(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[char]);
}
function action(label, name, style = '') {
  return '<button class="' + style + '" data-action="' + name + '">' + label + '</button>';
}
function showError(message) {
  const old = screen.querySelector('.error');
  if (old) old.remove();
  screen.insertAdjacentHTML('beforeend', '<p class="error">' + safe(message) + '</p>');
}
let lastRenderedState = null;

function render(data) {
  const snapshot = JSON.stringify(data);
  if (snapshot === lastRenderedState) return;
  lastRenderedState = snapshot;
  state = data;
  countLabel.textContent = data.count + ' یاریزان';
  if (data.isManager) return renderManager(data);
  if (data.isPlayer) return renderPlayer(data);

  if (data.canBecomeManager || data.phase === 'waiting-manager') {
    screen.innerHTML = '<h2>دروستکرنا ژوورەکێ</h2><p class="muted">نە ڕێڤەبەرەکێ چالاک نینە. تو دشێی ببیتە ڕێڤەبەر.</p>' +
      action('ببە ڕێڤەبەر', 'become-manager') +
      '<p class="notice">پشتی هەلبژارتنا ڕێڤەبەری، ئەوانێن دی دکارن وەک یاریزان پەیوەندیێ بکەن.</p>';
  } else if (data.phase === 'lobby') {
    screen.innerHTML = '<h2>پەیوەندی ب ژوورێ بکە</h2><label for="playerName">ناڤێ یاریزان</label><input id="playerName" maxlength="32" autocomplete="nickname" placeholder="ناڤێ خو بنڤیسە">' +
      '<div class="actions">' + action('پەیوەندی', 'join') + '</div>';
  } else {
    screen.innerHTML = '<h2>ئێکەم گەڕ د دەستپێکرنێ دایە</h2><p class="muted">تۆمارکرن گرتییە. چاڤەڕێ بکە ڕێڤەبەر گەڕەکا نوی دەست پێ بکەت.</p>';
  }
}
function renderPlayer(data) {
  if (data.phase === 'shared') {
    if (data.myRole) {
      screen.innerHTML = '<h2 class="center">ئەڤە رولێ تەیە</h2><div class="big-role"><small>پشتی پێنج چرکەیان ژ دەستپێکا دابەشکرنێ وێ ژێ بچیت</small>' + safe(data.myRole) + '</div><p class="muted center">رولێ خو بپارێزە. پشتی تەمامبوونا دەمێ، نوو نیشاندانەوەیا وی نابیت.</p>';
    } else {
      screen.innerHTML = '<h2>دەمێ نیشاندانا رولان تەمام بوو</h2><p class="muted">پێنج چرکە تەمام بوون، یان تو پەڕەیێ پشتی تەمامبوونا وان ڤەکر. نوو ڤەگەڕاندنا رولێ نابیت.</p>';
    }
  } else {
    screen.innerHTML = '<h2>تو د ژوورێ دای</h2><p>بخێرهاتی ' + safe(data.myName) + '.</p><div class="notice">تو د لیستا چاڤەڕێکرنێ دای. پەڕەیێ نوو بکە بۆ دیتنا دۆخێ نوو.</div>' +
      action('نووکرنا پەڕەیێ', 'reload', 'btn-secondary');
  }
}
function renderManager(data) {
  const players = (data.players || []).map(player =>
    '<div class="player"><span class="player-name">' + safe(player.name) + '</span><span>' +
    (player.role ? '<span class="role-tag">' + safe(player.role) + '</span> ' : '') +
    '<button class="btn-danger" data-action="remove" data-id="' + safe(player.id) + '">ژێبرن</button></span></div>'
  ).join('') || '<p class="muted">چاڤەڕێیا پەیوەندیکرنا یاریزان.</p>';

  const mafiaRoleNames = new Set([
    'سەرۆکێ مافیا',
    'دکتۆرێ مافیا',
    'فێڵبازێ مافیا',
    'بێدەنگکەرێ مافیا',
    'مافیایێ سادە ١',
    'مافیایێ سادە ٢',
    'مافیایێ سادە ٣'
  ]);
  const allRoles = data.roles || [];
  const mafiaRoles = [];
  const citizenRoles = [];
  allRoles.forEach((role, index) => {
    const group = data.roleGroups && data.roleGroups[role]
      ? data.roleGroups[role]
      : (mafiaRoleNames.has(role) || String(role).includes('مافیا') ? 'mafia' : 'citizen');
    (group === 'mafia' ? mafiaRoles : citizenRoles).push({ role, index });
  });
  const renderRoleGroup = (items, emptyText) => items.length
    ? '<div class="role-list">' + items.map(({ role, index }) =>
        '<span class="chip">' + safe(role) + '<button aria-label="ژێبرن الدور" data-action="remove-role" data-index="' + index + '">×</button></span>'
      ).join('') + '</div>'
    : '<p class="muted">' + emptyText + '</p>';

  let controls;
  if (data.phase === 'shared') {
    controls = '<p class="success">رول هاتن دابەشکرن. نیشاندانا وان بۆ یاریزان پشتی پێنج چرکەیان ژ کرتنا دوگمەیا دابەشکرنێ تەمام بوو.</p>' +
      action('گەڕەکا نوی', 'new-round');
  } else {
    controls = '<label for="roleInput">زێدەکرنا رولەکی</label><div class="actions"><input id="roleInput" maxlength="40" placeholder="ناڤێ رولێ بنڤیسە"><select id="roleGroupInput" aria-label="جۆرێ رولێ"><option value="mafia">مافیا</option><option value="citizen" selected>هاوڵاتیان</option></select><button data-action="add-role">زێدە بکە</button></div>' +
      '<section class="role-group"><h4>رولێن مافیا</h4>' + renderRoleGroup(mafiaRoles, 'هێشتا چ رولێن مافیایێ نینن.') + '</section>' +
      '<section class="role-group"><h4>رولێن هاوڵاتیان</h4>' + renderRoleGroup(citizenRoles, 'هێشتا چ رولێن هاوڵاتیان نینن.') + '</section>' +
      action('دابەشکرنا رولان', 'share') +
      '<p class="muted">تو دشێی لیستا رولان بگوهۆڕی بەرێ دابەشکرنێ. رول ب شێوەیەکێ هەڕەمەکی دێ ل سەر یاریزان هێنە دابەشکرن.</p>';
  }

  const wifiPanel = '<div class="wifi-panel"><h3>پەیوەندی یاریزانان ب Wi-Fi</h3>' +
    (data.joinUrl
      ? '<button type="button" class="btn-secondary" data-action="toggle-qr" aria-expanded="false">نیشاندانا QR کۆدێ</button><img id="wifiQrImage" class="wifi-qr" src="/api/qr" alt="QR code بۆ پەیوەندی ب ژوورێ" hidden /><p class="wifi-url" dir="ltr">' + safe(data.joinUrl) + '</p><p class="muted">یاریزان دکارن QR کۆدێ بسکەنن یان ئەڤ ناڤونیشانە ل وێبگەڕێ بنڤیسن. پێدڤییە هەمی ئامێر ل هەمان Wi-Fi بن.</p>'
      : '<p class="muted">ناڤونیشانا Wi-Fi نەهاتییە دیتن. دڵنیابە کو Wi-Fi چالاکە.</p>') +
    '</div><div class="divider"></div>';
  screen.innerHTML = '<h2>پانێلا ڕێڤەبەری</h2><p class="muted">گەڕ ' + data.round + ' · ژمارا یاریزان: ' + data.count + '</p>' + wifiPanel +
    '<div class="divider"></div><h3>یاریزان</h3>' + players +
    '<div class="divider"></div><h3>رول</h3>' + controls +
    '<div class="divider"></div>' + action('بەردانا ڕێڤەبەری', 'release', 'btn-danger');
}

function connectWebSocket() {
  if (socket) {
    socket.onclose = null;
    socket.close();
  }

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(protocol + '//' + location.host + '/ws');

  socket.addEventListener('open', () => {
    reconnectDelay = 500;
  });

  socket.addEventListener('message', event => {
    try {
      render(JSON.parse(event.data));
    } catch (error) {
      console.error('[ws] Invalid server message:', error);
    }
  });

  socket.addEventListener('close', () => {
    setTimeout(connectWebSocket, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 5000);
  });

  socket.addEventListener('error', () => socket.close());
}
document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || busy) return;
  const name = button.dataset.action;
  if (name === 'toggle-qr') {
    const qr = document.getElementById('wifiQrImage');
    if (!qr) return;
    qr.hidden = !qr.hidden;
    button.textContent = qr.hidden ? 'نیشاندانا QR کۆدێ' : 'ڤەشارتنا QR کۆدێ';
    button.setAttribute('aria-expanded', String(!qr.hidden));
    return;
  }
  busy = true;
  button.disabled = true;
  try {
    if (name === 'become-manager') {
      await request('/api/manager', {});
      connectWebSocket();
    }
    if (name === 'join') {
      const input = document.getElementById('playerName');
      await request('/api/join', { name: input.value });
      connectWebSocket();
      screen.innerHTML = '<h2>تو هاتی تۆمارکرن</h2><p class="success">ناڤێ تە هاتە پاراستن. دڤێ گەڕێ دا تو نەشێی بگوهۆڕی.</p><p class="muted">دوگمەیا نووکرنا پەڕەیێ بکرتە بۆ چوونا دۆخێ چاڤەڕێکرنێ.</p>' + action('نووکرنا پەڕەیێ', 'reload', 'btn-secondary');
      return;
    }
    if (name === 'add-role') {
      const input = document.getElementById('roleInput');
      const value = input.value.trim();
      if (!value) throw new Error('پێشتر ناڤێ رولێ بنڤیسە.');
      const roleGroup = document.getElementById('roleGroupInput').value;
      const roleGroups = { ...(state.roleGroups || {}), [value]: roleGroup };
      await request('/api/roles', { roles: [...state.roles, value], roleGroups });
    }
    if (name === 'remove-role') {
      const roles = [...state.roles];
      const removedRole = roles.splice(Number(button.dataset.index), 1)[0];
      const roleGroups = { ...(state.roleGroups || {}) };
      delete roleGroups[removedRole];
      await request('/api/roles', { roles, roleGroups });
    }
    if (name === 'share') await request('/api/share', {});
    if (name === 'remove') await request('/api/player/remove', { id: button.dataset.id });
    if (name === 'new-round') await request('/api/round/new', {});
    if (name === 'release') await request('/api/manager/release', {});
    if (name === 'reload') { location.reload(); return; }
    // The server pushes the updated state over the WebSocket.
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
  }
});

connectWebSocket();
