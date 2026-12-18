const screen = document.getElementById('screen');
const countLabel = document.getElementById('count');
let state = null;
let busy = false;

async function request(path, data) {
  const response = await fetch(path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    cache: 'no-store'
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'تعذّر تنفيذ الطلب.');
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
function render(data) {
  state = data;
  countLabel.textContent = data.count + ' لاعب';
  if (data.isManager) return renderManager(data);
  if (data.isPlayer) return renderPlayer(data);

  if (data.phase === 'waiting-manager') {
    screen.innerHTML = '<h2>إنشاء غرفة</h2><p class="muted">أول زائر فقط يستطيع اختيار أن يكون المنظّم. بعد اختياره، ينضم الزوار الآخرون كلاعبين.</p>' +
      action('أصبح المنظّم', 'become-manager') +
      '<p class="notice">إذا لم تكن المنظّم، انتظر حتى يفتح أحدهم الغرفة.</p>';
  } else if (data.phase === 'lobby') {
    screen.innerHTML = '<h2>الانضمام إلى الغرفة</h2><label for="playerName">اسم اللاعب</label><input id="playerName" maxlength="32" autocomplete="nickname" placeholder="اكتب اسمك">' +
      '<div class="actions">' + action('انضمام', 'join') + '</div>';
  } else {
    screen.innerHTML = '<h2>الجولة بدأت</h2><p class="muted">التسجيل مغلق. انتظر المنظّم ليبدأ جولة جديدة.</p>';
  }
}
function renderPlayer(data) {
  if (data.phase === 'shared') {
    if (data.myRole) {
      screen.innerHTML = '<h2 class="center">هذا دورك</h2><div class="big-role"><small>سيختفي بعد خمس ثوانٍ من بداية التوزيع</small>' + safe(data.myRole) + '</div><p class="muted center">احفظ دورك. لن تتمكن من عرضه مرة أخرى بعد انتهاء الوقت.</p>';
    } else {
      screen.innerHTML = '<h2>انتهى عرض الأدوار</h2><p class="muted">انتهت الثواني الخمس أو فتحت الصفحة بعد انتهائها. لا يمكن استعادة الدور.</p>';
    }
  } else {
    screen.innerHTML = '<h2>أنت داخل الغرفة</h2><p>مرحباً ' + safe(data.myName) + '.</p><div class="notice">أنت في قائمة الانتظار. حدّث الصفحة يدوياً للانتقال إلى شاشة الانتظار.</div>' +
      action('تحديث الصفحة', 'reload', 'btn-secondary');
  }
}
function renderManager(data) {
  const players = (data.players || []).map(player =>
    '<div class="player"><span class="player-name">' + safe(player.name) + '</span><span>' +
    (player.role ? '<span class="role-tag">' + safe(player.role) + '</span> ' : '') +
    '<button class="btn-danger" data-action="remove" data-id="' + safe(player.id) + '">حذف</button></span></div>'
  ).join('') || '<p class="muted">بانتظار انضمام اللاعبين.</p>';

  const roles = (data.roles || []).map((role, index) =>
    '<span class="chip">' + safe(role) + '<button aria-label="حذف الدور" data-action="remove-role" data-index="' + index + '">×</button></span>'
  ).join('');

  let controls;
  if (data.phase === 'shared') {
    controls = '<p class="success">تم توزيع الأدوار. انتهى عرضها للاعبين بعد خمس ثوانٍ من الضغط على زر المشاركة.</p>' +
      action('جولة جديدة', 'new-round');
  } else {
    controls = '<label for="roleInput">إضافة دور</label><div class="actions"><input id="roleInput" maxlength="40" placeholder="اكتب اسم الدور"><button data-action="add-role">إضافة</button></div>' +
      '<div class="role-list">' + roles + '</div>' +
      action('مشاركة الأدوار', 'share') +
      '<p class="muted">يمكنك تعديل قائمة الأدوار قبل المشاركة. سيتم توزيعها عشوائياً على اللاعبين.</p>';
  }

  screen.innerHTML = '<h2>لوحة المنظّم</h2><p class="muted">الجولة ' + data.round + ' · عدد اللاعبين: ' + data.count + '</p>' +
    '<div class="divider"></div><h3>اللاعبون</h3>' + players +
    '<div class="divider"></div><h3>الأدوار</h3>' + controls +
    '<div class="divider"></div>' + action('التنازل عن التنظيم', 'release', 'btn-danger');
}

async function refresh() {
  try { render(await request('/api/state')); }
  catch (error) { showError(error.message); }
}
document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || busy) return;
  const name = button.dataset.action;
  busy = true;
  button.disabled = true;
  try {
    if (name === 'become-manager') await request('/api/manager', {});
    if (name === 'join') {
      const input = document.getElementById('playerName');
      await request('/api/join', { name: input.value });
      screen.innerHTML = '<h2>تم تسجيلك</h2><p class="success">تم حفظ اسمك. لا يمكن تغييره في هذه الجولة.</p><p class="muted">اضغط تحديث الصفحة للانتقال إلى شاشة الانتظار.</p>' + action('تحديث الصفحة', 'reload', 'btn-secondary');
      return;
    }
    if (name === 'add-role') {
      const input = document.getElementById('roleInput');
      const value = input.value.trim();
      if (!value) throw new Error('اكتب اسم الدور أولاً.');
      await request('/api/roles', { roles: [...state.roles, value] });
    }
    if (name === 'remove-role') {
      const roles = [...state.roles];
      roles.splice(Number(button.dataset.index), 1);
      await request('/api/roles', { roles });
    }
    if (name === 'share') await request('/api/share', {});
    if (name === 'remove') await request('/api/player/remove', { id: button.dataset.id });
    if (name === 'new-round') await request('/api/round/new', {});
    if (name === 'release') await request('/api/manager/release', {});
    if (name === 'reload') { location.reload(); return; }
    await refresh();
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
  }
});

refresh();
setInterval(refresh, 450);
