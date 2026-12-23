// Test de cribado de TDAH en adultos.
// Basado en los 18 síntomas de los criterios DSM-5 (redactados con palabras
// propias) más preguntas de inicio en la infancia, afectación y otras causas.
// NO es un diagnóstico. Todo se guarda solo en este teléfono (localStorage).

const $ = (s) => document.querySelector(s);
const view = $('#view');
const KEY_PROGRESS = 'tdah.progress';
const KEY_HISTORY = 'tdah.history';

// ---------- Preguntas ----------
const FREQ = ['Nunca', 'Rara vez', 'A veces', 'A menudo', 'Muy a menudo'];
const IMPACT = ['Nada', 'Poco', 'Bastante', 'Mucho'];

const SYMPTOMS = [
  // Inatención
  { id: 'i1', area: 'in', text: 'Me cuesta fijarme en los detalles o cometo errores por descuido (en el trabajo, estudios, formularios, mensajes).' },
  { id: 'i2', area: 'in', text: 'Me cuesta mantener la atención en tareas largas, lecturas, reuniones o conversaciones.' },
  { id: 'i3', area: 'in', text: 'Me dicen que parece que no escucho cuando me hablan, aunque no haya nada que me distraiga.' },
  { id: 'i4', area: 'in', text: 'Empiezo tareas pero las dejo a medias, o no sigo las instrucciones hasta el final.' },
  { id: 'i5', area: 'in', text: 'Me cuesta organizarme: calculo mal el tiempo, llego tarde, tengo desorden o no sé por dónde empezar.' },
  { id: 'i6', area: 'in', text: 'Evito o pospongo las tareas que exigen mucho esfuerzo mental continuado (informes, trámites, estudiar).' },
  { id: 'i7', area: 'in', text: 'Pierdo cosas que necesito (llaves, cartera, móvil, documentos, gafas).' },
  { id: 'i8', area: 'in', text: 'Me distraigo con facilidad con lo que pasa alrededor o con mis propios pensamientos.' },
  { id: 'i9', area: 'in', text: 'Olvido cosas del día a día: citas, pagos, devolver llamadas o mensajes, recados.' },
  // Hiperactividad / impulsividad
  { id: 'h1', area: 'hi', text: 'Muevo las manos o los pies, o no paro quieto en el asiento.' },
  { id: 'h2', area: 'hi', text: 'Me levanto en situaciones en las que se espera que siga sentado (reuniones, clase, comidas).' },
  { id: 'h3', area: 'hi', text: 'Me siento inquieto por dentro, con necesidad de moverme o hacer algo.' },
  { id: 'h4', area: 'hi', text: 'Me cuesta disfrutar de actividades tranquilas o relajarme sin hacer nada.' },
  { id: 'h5', area: 'hi', text: 'Voy "acelerado", como si tuviera un motor; a otros les cuesta seguirme el ritmo.' },
  { id: 'h6', area: 'hi', text: 'Hablo en exceso, más de lo que yo mismo quisiera.' },
  { id: 'h7', area: 'hi', text: 'Respondo antes de que terminen la pregunta o termino las frases de los demás.' },
  { id: 'h8', area: 'hi', text: 'Me cuesta esperar mi turno (filas, tráfico, conversaciones).' },
  { id: 'h9', area: 'hi', text: 'Interrumpo a otros o me meto en sus conversaciones o actividades.' },
];

const DOMAINS = [
  { id: 'd_work', text: 'Trabajo o estudios' },
  { id: 'd_home', text: 'Casa y tareas del día a día' },
  { id: 'd_rel', text: 'Pareja, familia y amistades' },
  { id: 'd_money', text: 'Dinero, pagos y trámites' },
  { id: 'd_self', text: 'Autoestima y cómo te sientes contigo mismo' },
];

const OTHER = [
  { id: 'o_sleep', text: 'Duermo mal o menos de 7 horas la mayoría de las noches.', tag: 'sueño' },
  { id: 'o_mood', text: 'Me siento triste, sin ganas o sin energía casi todo el tiempo desde hace más de 2 semanas.', tag: 'ánimo' },
  { id: 'o_anx', text: 'Tengo ansiedad o preocupaciones constantes que me cuesta controlar.', tag: 'ansiedad' },
  { id: 'o_subs', text: 'Consumo alcohol, cannabis u otras sustancias con frecuencia.', tag: 'sustancias' },
  { id: 'o_caf', text: 'Tomo mucha cafeína o bebidas energéticas (más de 3–4 al día).', tag: 'cafeína' },
  { id: 'o_sudden', text: 'Estas dificultades empezaron de repente siendo adulto (tras un golpe en la cabeza, una enfermedad o un estrés fuerte).', tag: 'inicio reciente' },
];

// Orden de las pantallas
const STEPS = [
  ...SYMPTOMS.map((q, i) => ({ type: 'freq', ...q, section: i < 9 ? 'Atención' : 'Actividad e impulsividad' })),
  { type: 'choice', id: 'child', section: 'Tu infancia', text: '¿Tenías varias de estas dificultades ya antes de los 12 años? (Si no lo recuerdas, piensa en lo que te contaban tus padres, profesores o notas del colegio.)', options: ['Sí, claramente', 'Algunas', 'No', 'No lo sé'] },
  ...DOMAINS.map((q) => ({ type: 'impact', ...q, section: '¿Cuánto te afectan estas dificultades en…?' })),
  ...OTHER.map((q) => ({ type: 'yesno', ...q, section: 'Otras causas posibles' })),
];

// ---------- Estado ----------
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };
let progress = load(KEY_PROGRESS, null); // { step, answers }

// ---------- Puntuación ----------
export function score(a) {
  const area = (x) => SYMPTOMS.filter((q) => q.area === x);
  const present = (q) => (a[q.id] ?? 0) >= 3; // "A menudo" o "Muy a menudo"
  const sum = (qs) => qs.reduce((s, q) => s + (a[q.id] ?? 0), 0);
  const inQ = area('in'), hiQ = area('hi');
  const r = {
    inCount: inQ.filter(present).length, hiCount: hiQ.filter(present).length,
    inScore: sum(inQ), hiScore: sum(hiQ),
    impactMax: Math.max(...DOMAINS.map((d) => a[d.id] ?? 0)),
    impactDomains: DOMAINS.filter((d) => (a[d.id] ?? 0) >= 2).map((d) => d.text),
    child: a.child, flags: OTHER.filter((o) => a[o.id] === 1).map((o) => o.tag),
  };
  const meetsIn = r.inCount >= 5, meetsHi = r.hiCount >= 5; // umbral DSM-5 para adultos
  r.presentation = meetsIn && meetsHi ? 'combinada' : meetsIn ? 'inatenta' : meetsHi ? 'hiperactiva-impulsiva' : null;
  const total = r.inCount + r.hiCount;

  if (r.presentation && r.impactMax >= 1) {
    if (total >= 14 || (r.impactMax === 3 && r.impactDomains.length >= 3)) r.level = 'marcado';
    else if (total >= 10 || r.impactMax >= 2) r.level = 'moderado';
    else r.level = 'leve';
  } else if (r.presentation || r.inCount >= 3 || r.hiCount >= 3 || r.inScore + r.hiScore >= 30) {
    r.level = 'rasgos';
  } else {
    r.level = 'bajo';
  }
  return r;
}

const LEVELS = {
  bajo: { title: 'Probabilidad baja', color: 'var(--ok)', text: 'Tus respuestas no muestran un patrón compatible con TDAH. Si aun así notas dificultades, pueden deberse a otras causas (sueño, estrés, ánimo) que también tienen solución.' },
  rasgos: { title: 'Algunos rasgos, por debajo del umbral', color: '#f0b44c', text: 'Tienes varios síntomas, pero no llegan al número o a la afectación que usan los criterios clínicos. Las estrategias de abajo te pueden ayudar mucho; si te afectan en tu vida, vale la pena consultarlo.' },
  leve: { title: 'Compatible con TDAH · nivel leve', color: '#f0b44c', text: 'Tus respuestas cumplen el número de síntomas de los criterios clínicos, con una afectación leve. Es recomendable una evaluación profesional para confirmarlo.' },
  moderado: { title: 'Compatible con TDAH · nivel moderado', color: '#ff9b52', text: 'Tus respuestas cumplen los criterios de síntomas y te afectan de forma notable. Te recomiendo pedir una evaluación profesional: el TDAH tiene tratamientos muy eficaces.' },
  marcado: { title: 'Compatible con TDAH · nivel marcado', color: 'var(--danger)', text: 'Tus respuestas muestran muchos síntomas y una afectación importante en varias áreas. Pide una evaluación profesional pronto: con tratamiento la mejora suele ser grande.' },
};
const PRES = {
  combinada: 'Presentación combinada (atención + actividad/impulsividad)',
  inatenta: 'Presentación predominantemente inatenta',
  'hiperactiva-impulsiva': 'Presentación predominantemente hiperactiva-impulsiva',
};

// ---------- Plan de acción ----------
function plan(r) {
  const s = [];
  const pro = ['moderado', 'marcado', 'leve'].includes(r.level) || (r.level === 'rasgos' && r.impactMax >= 2);
  if (pro) {
    s.push({ t: r.level === 'marcado' ? '1. Pide una evaluación profesional (prioridad)' : '1. Pide una evaluación profesional', items: [
      'Busca un <b>psiquiatra</b> (puede recetar medicación si hace falta) o un <b>psicólogo clínico/neuropsicólogo</b> con experiencia en TDAH adulto. Tu médico de cabecera puede derivarte.',
      'Lleva el <b>resumen de este test</b> (botón más abajo) y, si puedes, notas del colegio o alguien que te conociera de niño.',
      'Pregunta por las opciones con más evidencia: <b>psicoeducación</b>, <b>terapia cognitivo-conductual (TCC) para TDAH</b> y, si el profesional lo ve indicado, <b>medicación</b>.',
      'La medicación (estimulantes como metilfenidato o lisdexanfetamina, o no estimulantes como atomoxetina) está entre los tratamientos más eficaces para el TDAH, pero <b>solo la decide y ajusta un médico</b>. No tomes la de otra persona.',
    ] });
  }
  const n = pro ? 2 : 1;
  if (r.inCount >= 3 || r.presentation === 'inatenta' || r.presentation === 'combinada') {
    s.push({ t: `${n}. Estrategias para la atención y la organización`, items: [
      '<b>Saca todo de la cabeza:</b> una sola app de tareas y calendario para todo, con avisos. Si no está apuntado, no existe.',
      '<b>Divide en pasos ridículamente pequeños</b> ("abrir el documento", no "hacer el informe"). El primer paso es el más difícil.',
      '<b>Temporizador:</b> bloques de 25 min de trabajo + 5 de descanso (Pomodoro). Para tareas aburridas, prueba con solo 10 min.',
      '<b>Un sitio fijo</b> para llaves, cartera y cosas importantes, junto a la puerta. Usa localizadores (AirTag) si pierdes cosas a menudo.',
      '<b>Quita distracciones:</b> modo Concentración del iPhone, notificaciones apagadas, móvil en otra habitación cuando necesites centrarte.',
      '<b>Trabaja acompañado</b> ("body doubling"): tener a alguien cerca, aunque haga otra cosa, ayuda mucho a empezar y seguir.',
      '<b>Pagos y trámites en automático:</b> domiciliaciones y recordatorios recurrentes.',
    ] });
  }
  const m = s.length + 1;
  if (r.hiCount >= 3 || r.presentation === 'hiperactiva-impulsiva' || r.presentation === 'combinada') {
    s.push({ t: `${m}. Estrategias para la inquietud y la impulsividad`, items: [
      '<b>Canaliza el movimiento:</b> descansos activos cada hora, caminar mientras hablas por teléfono, un objeto para las manos en reuniones.',
      '<b>Regla de la pausa:</b> antes de responder en caliente o decidir algo importante, respira y cuenta hasta 10.',
      '<b>Compras:</b> espera 24 horas antes de cualquier compra no planificada.',
      '<b>En conversaciones:</b> apunta lo que quieres decir en vez de interrumpir; así no lo olvidas.',
    ] });
  }
  s.push({ t: `${s.length + 1}. Hábitos que mejoran los síntomas (para todos)`, items: [
    '<b>Ejercicio:</b> 30 minutos de ejercicio aeróbico la mayoría de los días mejora la atención durante horas.',
    '<b>Sueño:</b> 7–9 horas, con horario fijo. Dormir mal empeora todos los síntomas del TDAH (y los imita).',
    '<b>Alcohol, cannabis y cafeína en exceso</b> empeoran la concentración y el ánimo.',
    '<b>Comidas regulares</b> con proteína; evita pasar muchas horas sin comer.',
    '<b>Aprende sobre el TDAH:</b> entender cómo funciona tu cerebro reduce la culpa y ayuda a buscar soluciones.',
  ] });
  return s;
}

// ---------- Pantallas ----------
function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function intro() {
  const hist = load(KEY_HISTORY, []);
  view.innerHTML = `
    <section class="card">
      <h2>Test de cribado de TDAH en adultos</h2>
      <p class="small">Son <b>${STEPS.length} preguntas</b> (unos 5–8 minutos). Responde pensando en <b>cómo has sido en los últimos 6 meses</b>, no en un día concreto.</p>
      <p class="small">Al final verás la probabilidad, el tipo y el nivel aproximado, y un <b>plan de acción</b> según tu resultado.</p>
      <p class="small muted">⚠️ Es una herramienta de orientación basada en los criterios clínicos (DSM-5), <b>no un diagnóstico</b>. Solo un profesional puede diagnosticar el TDAH. Tus respuestas se guardan solo en este teléfono.</p>
      <div class="actions">
        ${progress ? `<button class="secondary" id="restart">Empezar de nuevo</button><button class="primary" id="go">Continuar (${progress.step + 1}/${STEPS.length})</button>`
          : '<button class="primary" id="go">Empezar el test</button>'}
      </div>
    </section>
    ${hist.length ? `<section class="card"><h2>Resultados anteriores</h2>${hist.slice().reverse().map((h, i) => `
      <button class="hist-row" data-i="${hist.length - 1 - i}">
        <span>${new Date(h.date).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        <span class="dot" style="background:${LEVELS[h.r.level].color}"></span><span>${LEVELS[h.r.level].title}</span>
      </button>`).join('')}</section>` : ''}`;
  $('#go').onclick = () => { if (!progress) progress = { step: 0, answers: {} }; question(); };
  $('#restart')?.addEventListener('click', () => { progress = { step: 0, answers: {} }; save(KEY_PROGRESS, progress); question(); });
  view.querySelectorAll('.hist-row').forEach((b) => { b.onclick = () => results(hist[+b.dataset.i], true); });
}

function question() {
  save(KEY_PROGRESS, progress);
  const i = progress.step, q = STEPS[i], val = progress.answers[q.id];
  const opts = q.type === 'freq' ? FREQ : q.type === 'impact' ? IMPACT : q.type === 'yesno' ? ['No', 'Sí'] : q.options;
  view.innerHTML = `
    <div class="q-progress"><div style="width:${(i / STEPS.length) * 100}%"></div></div>
    <p class="small muted q-count">${i + 1} de ${STEPS.length} · ${esc(q.section)}</p>
    <section class="card">
      <p class="q-text">${esc(q.text)}</p>
      <div class="q-opts">${opts.map((o, k) => `<button class="q-opt" aria-pressed="${val === k}" data-k="${k}">${esc(o)}</button>`).join('')}</div>
    </section>
    <div class="actions">
      <button class="ghost" id="prev" ${i === 0 ? 'disabled' : ''}>‹ Anterior</button>
      <button class="ghost" id="exit">Guardar y salir</button>
    </div>`;
  view.querySelectorAll('.q-opt').forEach((b) => {
    b.onclick = () => {
      progress.answers[q.id] = +b.dataset.k;
      if (i + 1 < STEPS.length) { progress.step++; question(); } else finish();
    };
  });
  $('#prev').onclick = () => { if (progress.step > 0) { progress.step--; question(); } };
  $('#exit').onclick = () => { save(KEY_PROGRESS, progress); intro(); };
  window.scrollTo(0, 0);
}

function finish() {
  const entry = { date: Date.now(), answers: progress.answers, r: score(progress.answers) };
  const hist = load(KEY_HISTORY, []);
  hist.push(entry);
  save(KEY_HISTORY, hist.slice(-20));
  progress = null;
  try { localStorage.removeItem(KEY_PROGRESS); } catch { /* */ }
  results(entry);
}

function summaryText(e) {
  const r = e.r, L = LEVELS[r.level];
  const lines = [
    `Resultado de cribado de TDAH (autoevaluación, no diagnóstica) — ${new Date(e.date).toLocaleDateString('es')}`,
    `Resultado: ${L.title}${r.presentation ? ' — ' + PRES[r.presentation] : ''}`,
    `Inatención: ${r.inCount}/9 síntomas frecuentes (puntuación ${r.inScore}/36)`,
    `Hiperactividad/impulsividad: ${r.hiCount}/9 síntomas frecuentes (puntuación ${r.hiScore}/36)`,
    `Síntomas antes de los 12 años: ${STEPS.find((s) => s.id === 'child').options[r.child] ?? 'sin responder'}`,
    `Áreas con afectación notable: ${r.impactDomains.length ? r.impactDomains.join(', ') : 'ninguna'}`,
    `Otros factores señalados: ${r.flags.length ? r.flags.join(', ') : 'ninguno'}`,
    '',
    'Síntomas marcados como "a menudo" o "muy a menudo":',
    ...SYMPTOMS.filter((q) => (e.answers[q.id] ?? 0) >= 3).map((q) => `• ${q.text} (${FREQ[e.answers[q.id]]})`),
  ];
  return lines.join('\n');
}

function results(e, fromHistory = false) {
  const r = e.r, L = LEVELS[r.level];
  const bar = (n, label) => `<div class="score-row"><span>${label}</span><div class="score-bar"><div style="width:${(n / 9) * 100}%"></div><i style="left:${(5 / 9) * 100}%"></i></div><b>${n}/9</b></div>`;
  const notes = [];
  if (r.child === 2 && r.level !== 'bajo') notes.push('Dijiste que de niño <b>no</b> tenías estas dificultades. En el TDAH los síntomas empiezan en la infancia; si aparecieron de adulto, es importante buscar otras causas con un profesional.');
  if (r.child === 3 && r.level !== 'bajo') notes.push('No sabes si tenías estas dificultades de niño: pregunta a tu familia o busca notas del colegio; al profesional le servirá.');
  if (r.flags.length) notes.push(`Marcaste <b>${r.flags.join(', ')}</b>. Estos factores pueden <b>imitar o empeorar</b> los síntomas del TDAH (y a menudo lo acompañan). Coméntalos en la consulta y trabájalos también: mejorarlos puede cambiar mucho el resultado.`);
  if (r.flags.includes('ánimo')) notes.push('Si alguna vez tienes pensamientos de hacerte daño, llama al número de emergencias de tu país o habla hoy mismo con alguien de confianza. Pedir ayuda funciona.');

  view.innerHTML = `
    <section class="card result-card" style="border-left:5px solid ${L.color}">
      <p class="small muted">${new Date(e.date).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <h2 style="font-size:21px">${L.title}</h2>
      ${r.presentation ? `<p class="small"><b>${PRES[r.presentation]}</b></p>` : ''}
      <p class="small">${L.text}</p>
      ${bar(r.inCount, 'Atención')}
      ${bar(r.hiCount, 'Actividad e impulsividad')}
      <p class="small muted">Síntomas que te pasan "a menudo" o "muy a menudo". La línea marca 5, el umbral clínico en adultos.</p>
      ${r.impactDomains.length ? `<p class="small"><b>Te afecta sobre todo en:</b> ${r.impactDomains.map(esc).join(', ')}.</p>` : ''}
    </section>
    ${notes.length ? `<section class="card"><h2>A tener en cuenta</h2>${notes.map((n) => `<p class="small">${n}</p>`).join('')}</section>` : ''}
    <h2 class="plan-title">Tu plan de acción</h2>
    ${plan(r).map((sec) => `<section class="card"><h2>${sec.t}</h2><ul class="plan">${sec.items.map((x) => `<li>${x}</li>`).join('')}</ul></section>`).join('')}
    <section class="card">
      <h2>Para tu médico</h2>
      <p class="small muted">Un resumen con tus respuestas para enseñarlo en la consulta.</p>
      <div class="actions"><button class="primary" id="share">Compartir resumen</button><button class="secondary" id="copy">Copiar</button></div>
    </section>
    <p class="small muted center">Herramienta orientativa basada en los criterios DSM-5. No sustituye una evaluación profesional.</p>
    <div class="actions"><button class="ghost" id="home">${fromHistory ? '‹ Volver' : 'Terminar'}</button><button class="ghost" id="again">Repetir el test</button></div>`;
  const txt = summaryText(e);
  $('#share').onclick = async () => {
    try { if (navigator.share) await navigator.share({ title: 'Resultado test TDAH', text: txt }); else throw new Error(); }
    catch (err) { if (err?.name !== 'AbortError') copy(); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(txt); $('#copy').textContent = '¡Copiado!'; } catch { /* */ } };
  $('#copy').onclick = copy;
  $('#home').onclick = intro;
  $('#again').onclick = () => { progress = { step: 0, answers: {} }; question(); };
  window.scrollTo(0, 0);
}

intro();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname }).catch(() => {});
}
