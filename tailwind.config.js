// Cores ligadas a variáveis CSS (css/styles.css): a paleta muda em um só lugar.
// slate = cinzas (--s-*) | accent = destaque (--ac-*) | income = receita (--in-*) | expense = despesa (--ex-*) | warn = alerta (--wa-*)
const scale = (prefix) => {
    const o = {};
    [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].forEach(k => { o[k] = 'rgb(var(--' + prefix + '-' + k + ') / <alpha-value>)'; });
    return o;
};
const accent = scale('ac');
module.exports = {
    darkMode: 'class',
    content: ['./index.html', './js/**/*.js'],
    theme: { extend: { fontFamily: { sans: ['Inter', 'sans-serif'] }, colors: {
        slate: scale('s'), indigo: accent, purple: accent, violet: accent,
        emerald: scale('in'), rose: scale('ex'), amber: scale('wa')
    } } }
};
