const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const WORKS_FILE = path.join(DATA_DIR, 'works.json');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, '[]');
if (!fs.existsSync(WORKS_FILE)) fs.writeFileSync(WORKS_FILE, '[]');

/* ---------- helpers ---------- */
function readJSON(file){
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch(e){ return []; }
}
function writeJSON(file, data){
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
function uid(prefix){
  return prefix + '_' + crypto.randomBytes(9).toString('base64url');
}
function now(){ return Date.now(); }

/* ---------- бот-модератор ---------- */
const EN_RE = /\b(fuck|fucking|shit|bitch|cunt|dick|pussy|whore|slut|asshole|nigger|faggot|bastard|porn|sex)\w*/i;
const PREFIXES = ['за','на','по','вы','у','про','пере','объ','отъ','разъ','подъ','при','недо','до','взъ','изъ','въ','съ'];

function ruBad(word){
  if (!word) return false;
  const w = word.toLowerCase();
  if (/ху[йеёяию]/.test(w) || w.includes('хуйн')) return true;
  if (w.includes('пизд')) return true;
  if (w.includes('бляд') || w.includes('блят')) return true;
  if (w === 'бля') return true;
  if (/сук(а|и|у|ин)/.test(w)) return true;
  if (w.startsWith('муд') && /[аио]/.test(w[3] || '')) return true;
  if (w.includes('гандон') || w.includes('гондон')) return true;
  if (w.includes('залуп')) return true;
  if (w.includes('дроч')) return true;
  if (w.includes('пидор') || w.includes('пидар') || w.includes('педик')) return true;
  if (w.includes('тварь') || w.includes('мраз')) return true;
  if (w.includes('херн') || w === 'хер') return true;
  if (w.startsWith('еб') || w.startsWith('ёб')) return true;
  for (const p of PREFIXES){
    if (w.startsWith(p + 'еб') || w.startsWith(p + 'ёб')) return true;
  }
  return false;
}

function hasProfanity(text){
  const t = String(text || '').toLowerCase();
  if (!t.trim()) return false;
  if (EN_RE.test(t)) return true;
  const words = t.split(/[^а-яёa-z0-9]+/i).filter(Boolean);
  for (const w of words) if (ruBad(w)) return true;
  return false;
}

/* ---------- auth ---------- */
function signToken(user){
  return jwt.sign(
    { sub: user.id, username: user.username },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function auth(required = true){
  return (req, res, next) => {
    const hdr = req.headers.authorization || '';
    const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    if (!token){
      if (required) return res.status(401).json({ error: 'Не авторизован' });
      return next();
    }
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      const users = readJSON(USERS_FILE);
      const user = users.find(u => u.id === payload.sub);
      if (!user){
        if (required) return res.status(401).json({ error: 'Пользователь не найден' });
        return next();
      }
      req.user = user;
      next();
    } catch(e){
      if (required) return res.status(401).json({ error: 'Неверный или истёкший токен' });
      next();
    }
  };
}

function publicUser(u){
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName || u.username,
    about: u.about || '',
    createdAt: u.createdAt
  };
}

/* ---------- middleware ---------- */
app.use(cors({ origin: true }));
app.use(express.json({ limit: '20mb' }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d' }));
app.use('/uploads', (req, res) => res.status(404).end());

/* ---------- регистрация ---------- */
app.post('/api/register', async (req, res) => {
  try {
    const { username, password, displayName } = req.body || {};
    const u = String(username || '').trim().toLowerCase();
    const p = String(password || '');
    const dn = String(displayName || '').trim();

    if (!u || u.length < 3 || u.length > 30 || !/^[a-z0-9_.]+$/.test(u)){
      return res.status(400).json({ error: 'Логин: 3–30 символов, только латиница, цифры, _ и .' });
    }
    if (p.length < 6){
      return res.status(400).json({ error: 'Пароль должен быть не короче 6 символов' });
    }
    if (dn.length > 60){
      return res.status(400).json({ error: 'Имя слишком длинное (макс. 60 символов)' });
    }
    if (dn && hasProfanity(dn)){
      return res.status(400).json({ error: '🤖 Бот-модератор: нецензурная лексика в имени' });
    }

    const users = readJSON(USERS_FILE);
    if (users.some(x => x.username === u)){
      return res.status(409).json({ error: 'Такой логин уже занят' });
    }

    const hash = await bcrypt.hash(p, 10);
    const user = {
      id: uid('u'),
      username: u,
      passwordHash: hash,
      displayName: dn || u,
      about: '',
      createdAt: now()
    };
    users.push(user);
    writeJSON(USERS_FILE, users);

    const token = signToken(user);
    res.json({ token, user: publicUser(user) });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Ошибка регистрации' });
  }
});

/* ---------- вход ---------- */
app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const u = String(username || '').trim().toLowerCase();
    const p = String(password || '');
    const users = readJSON(USERS_FILE);
    const user = users.find(x => x.username === u);
    if (!user) return res.status(401).json({ error: 'Неверный логин или пароль' });

    const ok = await bcrypt.compare(p, user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Неверный логин или пароль' });

    const token = signToken(user);
    res.json({ token, user: publicUser(user) });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Ошибка входа' });
  }
});

/* ---------- я ---------- */
app.get('/api/me', auth(true), (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/* ---------- профиль ---------- */
app.put('/api/profile', auth(true), (req, res) => {
  try {
    const { displayName, about } = req.body || {};
    const dn = String(displayName || '').trim();
    const ab = String(about || '').trim();

    if (dn.length > 60) return res.status(400).json({ error: 'Имя слишком длинное' });
    if (ab.length > 500) return res.status(400).json({ error: 'Описание слишком длинное' });
    if (dn && hasProfanity(dn)){
      return res.status(400).json({ error: '🤖 Бот-модератор: нецензурная лексика в имени' });
    }
    if (ab && hasProfanity(ab)){
      return res.status(400).json({ error: '🤖 Бот-модератор: нецензурная лексика в описании' });
    }

    const users = readJSON(USERS_FILE);
    const idx = users.findIndex(x => x.id === req.user.id);
    if (idx < 0) return res.status(404).json({ error: 'Пользователь не найден' });
    users[idx].displayName = dn || users[idx].username;
    users[idx].about = ab;
    writeJSON(USERS_FILE, users);

    res.json({ user: publicUser(users[idx]) });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Ошибка сохранения' });
  }
});

/* ---------- все работы (публично) ---------- */
app.get('/api/works', (req, res) => {
  try {
    const works = readJSON(WORKS_FILE);
    works.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ works });
  } catch(e){
    res.status(500).json({ error: 'Ошибка чтения' });
  }
});

/* ---------- мои работы ---------- */
app.get('/api/works/mine', auth(true), (req, res) => {
  try {
    const works = readJSON(WORKS_FILE)
      .filter(w => w.userId === req.user.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ works });
  } catch(e){
    res.status(500).json({ error: 'Ошибка чтения' });
  }
});

/* ---------- создать работу ---------- */
app.post('/api/works', auth(true), (req, res) => {
  try {
    const { img, author, school, date, title } = req.body || {};
    const a = String(author || '').trim();
    const s = String(school || '').trim();
    const d = String(date || '').trim();
    const t = String(title || '').trim();
    const dataUrl = String(img || '');

    if (!dataUrl.startsWith('data:image/')) return res.status(400).json({ error: 'Нужно изображение' });
    if (!a) return res.status(400).json({ error: 'Укажи имя или псевдоним' });
    if (!s) return res.status(400).json({ error: 'Укажи номер школы' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ error: 'Некорректная дата' });
    if (a.length > 60) return res.status(400).json({ error: 'Имя слишком длинное' });
    if (s.length > 20) return res.status(400).json({ error: 'Номер школы слишком длинный' });
    if (t.length > 100) return res.status(400).json({ error: 'Название слишком длинное' });

    if (hasProfanity(a) || hasProfanity(s) || hasProfanity(t)){
      return res.status(400).json({ error: '🤖 Бот-модератор: нецензурная лексика в подписи' });
    }

    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/);
    if (!m) return res.status(400).json({ error: 'Неподдерживаемый формат (png/jpeg/webp/gif)' });
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buf = Buffer.from(m[2], 'base64');

    if (buf.length > 3 * 1024 * 1024) return res.status(413).json({ error: 'Файл слишком большой (макс 3 МБ)' });
    if (buf.length < 500) return res.status(400).json({ error: 'Файл слишком маленький' });

    const id = uid('w');
    const filename = id + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
    const imageUrl = '/uploads/' + filename;

    const work = {
      id,
      userId: req.user.id,
      author: a,
      school: s,
      date: d,
      title: t,
      img: imageUrl,
      createdAt: now()
    };

    const works = readJSON(WORKS_FILE);
    works.push(work);
    writeJSON(WORKS_FILE, works);

    res.json({ work });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Ошибка публикации' });
  }
});

/* ---------- удалить работу ---------- */
app.delete('/api/works/:id', auth(true), (req, res) => {
  try {
    const works = readJSON(WORKS_FILE);
    const idx = works.findIndex(w => w.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Работа не найдена' });
    if (works[idx].userId !== req.user.id){
      return res.status(403).json({ error: 'Это не твоя работа' });
    }

    const filename = path.basename(works[idx].img);
    try { fs.unlinkSync(path.join(UPLOAD_DIR, filename)); } catch(e){}

    works.splice(idx, 1);
    writeJSON(WORKS_FILE, works);
    res.json({ ok: true });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Ошибка удаления' });
  }
});

/* ---------- 404 для API ---------- */
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Не найдено' });
});

/* ---------- статика ---------- */
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- fallback на index.html ---------- */
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log('🎨 Mazuka: http://localhost:' + PORT);
  if (!process.env.JWT_SECRET){
    console.log('JWT_SECRET не задан — сгенерирован временный. При перезапуске сессии сбросятся.');
  }
});
