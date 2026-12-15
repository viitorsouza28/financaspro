// Configuração equivalente à que ficava inline no HTML (Tailwind CDN 3.4.17).
const slatePalette = {};
[50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].forEach(k => {
    slatePalette[k] = 'rgb(var(--s-' + k + ') / <alpha-value>)';
});
module.exports = {
    darkMode: 'class',
    content: ['./index.html', './js/**/*.js'],
    theme: { extend: { fontFamily: { sans: ['Inter', 'sans-serif'] }, colors: { slate: slatePalette } } }
};
