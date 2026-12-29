        // =========================================================================
        // 1. ESTADO E PERSISTÊNCIA
        // =========================================================================
        const STORAGE_KEY = 'financas_pro_local_v1';
        const THEME_KEY = 'financas_pro_theme_v2';
        const PRIVACY_KEY = 'financas_pro_privacy_v1';
        const TAB_KEY = 'financas_pro_tab_v1';
        // =========================================================================
        // INFRAESTRUTURA: dinheiro em centavos, registro de erros e armazenamento seguro
        // =========================================================================
        // Valores continuam salvos em reais com 2 casas (compatível com backups e nuvem), mas toda soma e
        // subtração é feita em CENTAVOS INTEIROS, sem erro de ponto flutuante (ex.: 0,1 + 0,2 = 0,3).
        const Money = {
            // arredonda para 2 casas (mesma regra de sempre: meio centavo sobe)
            snap(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; },
            cents(n) { const v = Money.snap(n); return Number.isFinite(v) ? Math.round(v * 100) : 0; },
            add(...vals) { let c = 0; for (const v of vals) c += Money.cents(v); return c / 100; },
            sub(a, ...rest) { let c = Money.cents(a); for (const v of rest) c -= Money.cents(v); return c / 100; },
            sum(list, fn) { let c = 0; for (const x of list) c += Money.cents(fn ? fn(x) : x); return c / 100; }
        };

        // =========================================================================
        // DIGITAÇÃO DE VALORES: uma única máscara para todos os campos
        //   data-money            valor em R$ (data-money="signed" aceita negativo)
        //   data-pct              juros em %  (vírgula como nos outros campos)
        //   data-int              número inteiro (ex.: parcelas, respeita min/max)
        //   data-money-ref        base do aviso de valor atípico (entries | loans | card)
        // =========================================================================
        const MoneyInput = (function () {
            'use strict';
            const MAX_INT = 12;            // dígitos antes da vírgula (até 999.999.999.999,99)
            const ABS_LIMIT = 1000000;     // acima disso sempre pede confirmação
            const RATIO_LIMIT = 10;        // ou quando passa de 10x a média
            const RATIO_FLOOR = 1000;      // (só avisa por média a partir de R$ 1.000)
            const MIN_SAMPLES = 5;
            const centsFirst = true;       // padrão fixo em todos os valores: digitar 150000 mostra 1.500,00

            const kindOf = el => (!el || !el.matches) ? '' : el.matches('[data-money]') ? 'money' : el.matches('[data-pct]') ? 'pct' : el.matches('[data-int]') ? 'int' : '';
            const isSigned = el => el.getAttribute('data-money') === 'signed';
            const snap = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
            const digitsIn = s => (s.match(/\d/g) || []).length;
            const group = s => s.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
            const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); };

            // ---------- leitura de números (colagem inteligente) ----------
            // s só tem dígitos, '.' e ','. O último separador é o decimal quando aparecem os dois;
            // um separador só, seguido de exatamente 3 dígitos (1.234 ou 1,234), é milhar, porque dinheiro não tem 3 casas.
            function groupedToNumber(s) {
                const lastDot = s.lastIndexOf('.'), lastCom = s.lastIndexOf(',');
                let intPart, decPart = '';
                if (lastDot !== -1 && lastCom !== -1) {
                    const dec = lastDot > lastCom ? '.' : ',';
                    const thou = dec === '.' ? ',' : '.';
                    const i = s.lastIndexOf(dec);
                    intPart = s.slice(0, i);
                    decPart = s.slice(i + 1);
                    if (intPart.includes(dec) || decPart.includes(thou)) return null;
                    intPart = intPart.split(thou).join('');
                } else if (lastDot !== -1 || lastCom !== -1) {
                    const sep = lastDot !== -1 ? '.' : ',';
                    const parts = s.split(sep);
                    if (parts.length > 2) {
                        if (!parts[0] || parts[0].length > 3 || parts[0][0] === '0' || !parts.slice(1).every(p => p.length === 3)) return null;
                        intPart = parts.join('');
                    } else if (parts[1].length === 3 && parts[0].length >= 1 && parts[0].length <= 3 && parts[0][0] !== '0') {
                        intPart = parts[0] + parts[1];
                    } else { intPart = parts[0]; decPart = parts[1]; }
                } else intPart = s;
                intPart = intPart.replace(/^0+(?=\d)/, '');
                if (intPart === '') intPart = '0';
                if (intPart.length > MAX_INT) return null;
                const v = Number(intPart + (decPart ? '.' + decPart : ''));
                return Number.isFinite(v) ? v : null;
            }

            // "R$ 1.234,56", "1,234.56", "1234.56", "1 234,56", "-50", "(50)", "50-"
            function parsePlain(str) {
                let s = String(str == null ? '' : str).replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/R\$|US\$|\$|€|£/gi, '').replace(/\s+/g, '');
                if (!s) return null;
                let neg = false;
                s = s.replace(/[−–]/g, '-');
                if (s[0] === '(' && s[s.length - 1] === ')') { neg = true; s = s.slice(1, -1); }
                if (s[0] === '-') { neg = true; s = s.slice(1); } else if (s[0] === '+') s = s.slice(1);
                if (s[s.length - 1] === '-') { neg = true; s = s.slice(0, -1); }
                if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
                const v = groupedToNumber(s);
                return v === null ? null : (neg ? -v : v);
            }

            // Contas: + - * / x × ÷ ( ), sufixos k e mil (1,5k, 2mil). Analisador próprio, sem eval.
            function evalExpression(src) {
                let s = String(src == null ? '' : src).toLowerCase().replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/r\$|us\$|\$/g, '');
                s = s.replace(/(\d)\s+(?=\d)/g, '$1').replace(/\s+/g, '').replace(/[×x*]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-');
                if (!s || s.length > 120) return null;
                const re = /(\d[\d.,]*|[.,]\d[\d.,]*)(mil|k)?|[-+*/()]/gy;
                const toks = [];
                let m, last = 0;
                while ((m = re.exec(s)) !== null) {
                    if (m[1] !== undefined) {
                        const n = groupedToNumber(m[1]);
                        if (n === null) return null;
                        toks.push({ t: 'n', v: n * (m[2] ? 1000 : 1) });
                    } else toks.push({ t: m[0] });
                    last = re.lastIndex;
                }
                if (last !== s.length || !toks.length) return null;
                let i = 0;
                const peek = () => (toks[i] ? toks[i].t : '');
                function expr() {
                    let v = term();
                    while (peek() === '+' || peek() === '-') { const op = toks[i++].t; const r = term(); v = op === '+' ? v + r : v - r; }
                    return v;
                }
                function term() {
                    let v = factor();
                    while (peek() === '*' || peek() === '/') {
                        const op = toks[i++].t; const r = factor();
                        if (op === '/') { if (r === 0) throw new Error('div0'); v /= r; } else v *= r;
                    }
                    return v;
                }
                function factor() {
                    const t = toks[i];
                    if (!t) throw new Error('fim');
                    if (t.t === '+' || t.t === '-') { i++; const f = factor(); return t.t === '-' ? -f : f; }
                    if (t.t === 'n') { i++; return t.v; }
                    if (t.t === '(') { i++; const v = expr(); if (peek() !== ')') throw new Error('paren'); i++; return v; }
                    throw new Error('token');
                }
                try {
                    const v = expr();
                    if (i !== toks.length || !Number.isFinite(v) || Math.abs(v) >= 1e12) return null;
                    return v;
                } catch (e) { return null; }
            }

            // Número (com 2 casas) ou null quando não dá para entender
            function parse(str) {
                if (typeof str === 'number') return Number.isFinite(str) ? snap(str) : null;
                const p = parsePlain(str);
                const v = p !== null ? p : evalExpression(str);
                return v === null ? null : snap(v);
            }

            function fmt(v) {
                v = snap(v);
                if (v === 0) v = 0;
                const parts = Math.abs(v).toFixed(2).split('.');
                return (v < 0 ? '-' : '') + group(parts[0]) + ',' + parts[1];
            }

            // ---------- máscara por contagem de dígitos ----------
            function caretAfterDigits(f, n) {
                if (n <= 0) return 0;
                let c = 0;
                for (let i = 0; i < f.length; i++) { if (f[i] >= '0' && f[i] <= '9' && ++c === n) return i + 1; }
                return f.length;
            }

            // Separa o que foi digitado: número comum ou conta (modo expressão)
            function classify(raw, pos, signed) {
                let out = '', np = 0, neg = false, expr = false, seen = false, leading = true;
                const keep = (ch, i) => { out += ch; if (i < pos) np++; };
                for (let i = 0; i < raw.length; i++) {
                    const c = raw[i];
                    if (c >= '0' && c <= '9') { seen = true; leading = false; keep(c, i); }
                    else if (c === ',' || c === '.') { leading = false; keep(c, i); }
                    else if (c === '-' || c === '−' || c === '–') {
                        if (leading) { if (signed) neg = true; }
                        else if (seen) { expr = true; keep('-', i); }
                    }
                    else if (c === '(') { leading = false; expr = true; keep(c, i); }
                    else if (c === ')') { if (expr) keep(c, i); }
                    else if (c === '+' || c === '*' || c === '/' || c === '×' || c === '÷') {
                        if (seen || out.slice(-1) === ')') { expr = true; keep(c === '×' ? '*' : c === '÷' ? '/' : c, i); }
                    }
                    else if (/[xXkKmMiIlL]/.test(c)) { if (seen) { expr = true; keep(c.toLowerCase(), i); } }
                }
                return { out, np, neg, expr };
            }

            // out: só dígitos, '.' e ','; pos: cursor dentro de out. O cursor é recolocado contando dígitos.
            function maskText(out, pos, neg) {
                if (!/\d/.test(out)) return { text: neg ? '-' : '', caret: neg ? 1 : 0 };
                const ci = out.indexOf(',');
                const intRaw = ci === -1 ? out : out.slice(0, ci);
                const decRaw = ci === -1 ? '' : out.slice(ci + 1);
                const inDec = ci !== -1 && pos > ci;
                let ints = intRaw.replace(/\D/g, '');
                const rawBefore = inDec ? ints.length : digitsIn(intRaw.slice(0, Math.min(pos, intRaw.length)));
                const stripped = ints.replace(/^0+/, '');
                let before = Math.max(0, rawBefore - (ints.length - stripped.length));
                ints = stripped.slice(0, MAX_INT);
                if (!ints) { ints = '0'; before = rawBefore > 0 ? 1 : 0; }
                before = Math.min(before, ints.length);
                const dec = decRaw.replace(/\D/g, '').slice(0, 2);
                const f = group(ints);
                let text = f + ',' + dec.padEnd(2, '0');
                let caret = inDec ? f.length + 1 + Math.min(digitsIn(out.slice(ci + 1, pos)), 2) : caretAfterDigits(f, before);
                if (neg) { text = '-' + text; caret += 1; }
                return { text, caret };
            }

            // Modo "centavos primeiro" (como app de banco): 150000 → 1.500,00
            function maskCents(out, neg) {
                let d = out.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_INT + 2);
                if (!d) return { text: neg ? '-' : '', caret: neg ? 1 : 0 };
                d = d.padStart(3, '0');
                const text = (neg ? '-' : '') + group(d.slice(0, -2).replace(/^0+(?=\d)/, '')) + ',' + d.slice(-2);
                return { text, caret: text.length };
            }

            // raw é prev com exatamente um caractere a menos?
            function removedChar(prev, raw) {
                if (raw.length !== prev.length - 1) return null;
                let i = 0;
                while (i < raw.length && prev[i] === raw[i]) i++;
                return prev.slice(i + 1) === raw.slice(i) ? { idx: i, ch: prev[i] } : null;
            }

            function applyText(el, text, caret) {
                if (el.value !== text) el.value = text;
                try { el.setSelectionRange(caret, caret); } catch (e) { /* tipo sem seleção */ }
                el._mPrev = el.value;
            }

            function fire(el) { // avisa quem escuta "input" (ex.: updateGastoHint) sem passar pela máscara de novo
                const ev = new Event('input', { bubbles: true });
                ev.__money = true;
                el.dispatchEvent(ev);
            }

            function setInvalid(el, msg) { el.setAttribute('aria-invalid', 'true'); if (el.setCustomValidity) el.setCustomValidity(msg); }
            function clearInvalid(el) { if (el.getAttribute('aria-invalid')) el.removeAttribute('aria-invalid'); if (el.setCustomValidity) el.setCustomValidity(''); }

            function onMoneyInput(el, e) {
                const type = e.inputType || '';
                const signed = isSigned(el);
                let raw = el.value;
                let pos = el.selectionStart == null ? raw.length : el.selectionStart;
                const prev = el._mPrev == null ? '' : el._mPrev;
                clearInvalid(el);

                // Colar, arrastar ou autopreencher: lê o valor inteiro
                if (/^insertFrom(Paste|Drop|Yank)$|^insertReplacementText$/.test(type)) {
                    const v = parse(raw);
                    if (v !== null && (signed || v >= 0)) { applyText(el, fmt(v), fmt(v).length); el._mExpr = false; return; }
                }

                // Apagou um separador: vírgula volta; ponto de milhar apaga o dígito ao lado
                if (!el._mExpr && type.indexOf('delete') === 0 && prev) {
                    const d = removedChar(prev, raw);
                    if (d && d.ch === ',') { applyText(el, prev, type === 'deleteContentForward' ? d.idx + 1 : d.idx); return; }
                    if (d && d.ch === '.') {
                        if (type === 'deleteContentForward') { raw = prev.slice(0, d.idx) + prev.slice(d.idx + 2); pos = d.idx; }
                        else { raw = prev.slice(0, d.idx - 1) + prev.slice(d.idx); pos = d.idx - 1; }
                    }
                }

                // Vírgula/ponto digitado: pula para os centavos (a tecla não entra no texto)
                let jumpDec = false;
                if (!el._mExpr && !centsFirst && type === 'insertText' && (e.data === ',' || e.data === '.')) {
                    raw = raw.slice(0, pos - 1) + raw.slice(pos); pos -= 1; jumpDec = true;
                }

                const c = classify(raw, pos, signed);
                if (c.expr) { // conta: 1200/3, 50*3, 100+50, 1,5k, 2mil
                    let text = c.out, caret = c.np;
                    if (!el._mExpr) { // acabou de virar conta: tira o ",00" automático depois do cursor
                        if (/^,?0{0,2}$/.test(text.slice(caret))) text = text.slice(0, caret);
                    }
                    if (c.neg) { text = '-' + text; caret += 1; }
                    el._mExpr = true;
                    applyText(el, text, caret);
                    return;
                }
                el._mExpr = false;
                let res;
                if (centsFirst) res = maskCents(c.out, c.neg);
                else {
                    res = maskText(c.out, c.np, c.neg);
                    if (jumpDec) {
                        if (!res.text || res.text === '-') res = { text: (c.neg ? '-' : '') + '0,00', caret: (c.neg ? 1 : 0) + 2 };
                        else res.caret = res.text.indexOf(',') + 1;
                    }
                }
                applyText(el, res.text, res.caret);
            }

            function onPctInput(el) {
                const raw = el.value, pos = el.selectionStart == null ? raw.length : el.selectionStart;
                let out = '', np = 0, sep = false, ints = 0, decs = 0;
                for (let i = 0; i < raw.length; i++) {
                    let c = raw[i], ok = false;
                    if (c >= '0' && c <= '9') {
                        if (sep) { if (decs < 2) { decs++; ok = true; } } else if (ints < 4) { ints++; ok = true; }
                    } else if ((c === ',' || c === '.') && !sep) { sep = true; c = ','; ok = true; }
                    if (ok) { out += c; if (i < pos) np++; }
                }
                if (out !== raw) { el.value = out; try { el.setSelectionRange(np, np); } catch (e) { /* ok */ } }
            }

            function onIntInput(el) {
                let out = el.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
                const max = parseInt(el.getAttribute('max'), 10);
                if (out && max && parseInt(out, 10) > max) out = String(max);
                if (out !== el.value) el.value = out;
            }

            // ---------- fechar o valor (ao sair do campo, Enter, "=") ----------
            function commit(el) {
                const kind = kindOf(el);
                if (kind === 'pct') {
                    const t = el.value.replace(/,$/, '');
                    const v = parseFloat(t.replace(',', '.'));
                    el.value = Number.isFinite(v) ? String(v).replace('.', ',') : '';
                    return true;
                }
                if (kind === 'int') {
                    if (el.value === '') return true;
                    let v = parseInt(el.value, 10);
                    const min = parseInt(el.getAttribute('min'), 10), max = parseInt(el.getAttribute('max'), 10);
                    if (!Number.isFinite(v)) { el.value = ''; return true; }
                    if (Number.isFinite(min) && v < min) v = min;
                    if (Number.isFinite(max) && v > max) v = max;
                    el.value = String(v);
                    return true;
                }
                const t = el.value.trim();
                if (t === '') { clearInvalid(el); return true; }
                if (t === '-') { el.value = ''; el._mPrev = ''; el._mExpr = false; clearInvalid(el); return true; }
                if (!el._mExpr && /^-?\d{1,3}(\.\d{3})*,\d{2}$/.test(t)) { clearInvalid(el); return true; }
                const v = parse(t);
                if (v === null) { setInvalid(el, 'Valor ou conta inválida'); return false; }
                if (v < 0 && !isSigned(el)) { setInvalid(el, 'Este campo não aceita valor negativo'); return false; }
                el.value = fmt(v);
                el._mPrev = el.value;
                el._mExpr = false;
                clearInvalid(el);
                return true;
            }

            // ---------- aviso de valor atípico ----------
            function refStats(el) {
                const st = (typeof window !== 'undefined' && window.appState) || {};
                const kind = el.getAttribute('data-money-ref') || (el.hasAttribute('data-month-cell') || el.hasAttribute('data-month-card-cell') ? 'month' : '');
                const abs = v => Math.abs(Number(v) || 0);
                let arr = [], label = '';
                if (kind === 'month') {
                    const parts = (el.getAttribute('data-month-cell') || el.getAttribute('data-month-card-cell') || '').split(':');
                    (st.months || []).forEach((m, i) => { if (String(i) !== parts[0]) { const v = abs(m[parts[1]]); if (v) arr.push(v); } });
                    label = 'outros meses dessa coluna';
                } else if (kind === 'entries') {
                    (st.entries || []).forEach(x => arr.push(abs(x.amount)));
                    (st.futureEvents || []).forEach(x => arr.push(abs(x.amount)));
                    label = 'seus lançamentos';
                } else if (kind === 'loans') {
                    (st.loans || []).forEach(x => arr.push(abs(x.principal)));
                    label = 'seus empréstimos';
                } else if (kind === 'card') {
                    (st.cardTransactions || []).forEach(x => arr.push(abs(x.amount)));
                    (st.entries || []).filter(x => x.kind === 'gasto').forEach(x => arr.push(abs(x.amount)));
                    label = 'suas compras no cartão';
                }
                arr = arr.filter(v => v > 0);
                if (arr.length < MIN_SAMPLES) return null;
                return { avg: arr.reduce((a, b) => a + b, 0) / arr.length, label };
            }

            function brl(v) {
                return typeof formatBRL === 'function' ? formatBRL(v) : 'R$ ' + fmt(v);
            }

            // devolve a mensagem de aviso, ou '' quando o valor é normal
            function outlierMessage(el, v) {
                const a = Math.abs(v);
                const before = parse(el._mFocusVal || '');
                if (before !== null && a <= Math.abs(before)) return ''; // só avisa quando o valor aumenta
                if (a > ABS_LIMIT) return `O valor ${brl(a)} passa de ${brl(ABS_LIMIT)}. Pode ter sido um zero a mais.`;
                const ref = refStats(el);
                if (ref && a >= RATIO_FLOOR && a > ref.avg * RATIO_LIMIT) {
                    return `O valor ${brl(a)} é cerca de ${Math.round(a / ref.avg)} vezes a média de ${ref.label} (${brl(ref.avg)}). Pode ter sido um zero a mais.`;
                }
                return '';
            }

            function askOutlier(msg, onOk, onCancel) {
                if (typeof openConfirmModal !== 'function') { onOk(); return; }
                openConfirmModal('Valor muito acima do normal', msg + ' Confirma esse valor?', onOk);
                const cancel = document.getElementById('confirm-cancel');
                if (cancel) cancel.onclick = () => { if (typeof closeConfirmModal === 'function') closeConfirmModal(); onCancel(); };
            }

            // ---------- campos seguintes, Enter e dica do teclado ----------
            function focusables(form) {
                return Array.prototype.filter.call(form.elements, f => {
                    if (f.disabled || f.readOnly) return false;
                    if (f.tagName === 'INPUT' && /^(hidden|button|submit|reset|file|image|checkbox|radio)$/.test(f.type)) return false;
                    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) return false;
                    return f.offsetParent !== null;
                });
            }
            function nextField(el) {
                if (!el.form) return null;
                const list = focusables(el.form);
                const i = list.indexOf(el);
                return i !== -1 && list[i + 1] ? list[i + 1] : null;
            }
            function setEnterHint(el) {
                try { el.enterKeyHint = nextField(el) ? 'next' : 'done'; } catch (e) { /* navegador antigo */ }
            }

            // ---------- barra de atalhos (±, + − × ÷, mil, limpar) ----------
            let bar = null, active = null;
            const dockMQ = (typeof window !== 'undefined' && window.matchMedia) ? window.matchMedia('(pointer: coarse), (max-width: 768px)') : { matches: false };

            function injectStyle() {
                const st = document.createElement('style');
                st.textContent = `
                    input[aria-invalid="true"] { border-color: #e05d5d !important; box-shadow: 0 0 0 2px rgb(224 93 93 / .35) !important; }
                    .mi-bar { position: fixed; z-index: 9999; display: none; align-items: center; gap: 6px; padding: 6px 8px; overflow-x: auto;
                        background: #fff; border: 1px solid rgb(var(--s-200)); box-shadow: 0 8px 24px rgb(0 0 0 / .18); }
                    html.dark .mi-bar { background: rgb(var(--s-900)); border-color: rgb(var(--s-700)); }
                    .mi-bar.mi-docked { border-radius: 0; border-width: 1px 0 0; }
                    .mi-bar:not(.mi-docked) { border-radius: 14px; padding: 4px; }
                    .mi-bar:not(.mi-docked) [data-op] { display: none; }
                    .mi-btn { flex: 0 0 auto; min-width: 42px; height: 38px; padding: 0 10px; border: 0; border-radius: 10px; cursor: pointer;
                        font: 600 15px/1 Inter, sans-serif; background: rgb(var(--s-100)); color: rgb(var(--s-700)); -webkit-tap-highlight-color: transparent; }
                    html.dark .mi-btn { background: rgb(var(--s-800)); color: rgb(var(--s-200)); }
                    .mi-btn:active { background: rgb(var(--s-200)); }
                    html.dark .mi-btn:active { background: rgb(var(--s-700)); }
                    .mi-btn[aria-pressed="true"] { background: #1696b3; color: #fff; }
                    .mi-sp { flex: 1 1 auto; }`;
                document.head.appendChild(st);
            }

            function ensureBar() {
                if (bar) return bar;
                injectStyle();
                bar = document.createElement('div');
                bar.className = 'mi-bar';
                bar.setAttribute('role', 'toolbar');
                bar.setAttribute('aria-label', 'Atalhos de valor');
                const b = (act, label, title, extra) => `<button type="button" tabindex="-1" class="mi-btn" data-act="${act}" ${extra || ''} aria-label="${title}" title="${title}">${label}</button>`;
                bar.innerHTML =
                    b('sign', '±', 'Trocar sinal (positivo/negativo)') +
                    b('+', '+', 'Somar', 'data-op') + b('-', '−', 'Subtrair', 'data-op') +
                    b('*', '×', 'Multiplicar', 'data-op') + b('/', '÷', 'Dividir', 'data-op') +
                    b('mil', 'mil', 'Mil (2mil = 2.000)', 'data-op') +
                    '<span class="mi-sp"></span>' +
                    b('clear', '<i class="ph-bold ph-x-circle"></i>', 'Limpar campo');
                const keepFocus = ev => ev.preventDefault();
                bar.addEventListener('pointerdown', keepFocus);
                bar.addEventListener('mousedown', keepFocus);
                bar.addEventListener('click', onBarClick);
                document.body.appendChild(bar);
                return bar;
            }

            function showBar(el) {
                active = el;
                if (kindOf(el) !== 'money') { hideBar(); return; }
                ensureBar();
                const sign = bar.querySelector('[data-act="sign"]');
                if (sign) sign.style.display = isSigned(el) ? '' : 'none';
                bar.style.display = 'flex';
                placeBar();
                if (dockMQ.matches) setTimeout(() => { if (active === el && document.activeElement === el) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* ok */ } placeBar(); } }, 300);
            }
            function hideBar() { if (bar) bar.style.display = 'none'; }

            function placeBar() {
                if (!bar || bar.style.display === 'none' || !active) return;
                const vv = window.visualViewport;
                const docked = dockMQ.matches;
                bar.classList.toggle('mi-docked', docked);
                const bh = bar.offsetHeight || 48;
                if (docked) {
                    const left = vv ? vv.offsetLeft : 0, width = vv ? vv.width : window.innerWidth;
                    const top = (vv ? vv.offsetTop + vv.height : window.innerHeight) - bh;
                    Object.assign(bar.style, { left: left + 'px', width: width + 'px', top: top + 'px' });
                } else {
                    const r = active.getBoundingClientRect(), bw = bar.offsetWidth;
                    let top = r.bottom + 6;
                    if (top + bh > window.innerHeight - 4) top = Math.max(4, r.top - bh - 6);
                    const left = Math.min(Math.max(4, r.right - bw), Math.max(4, window.innerWidth - bw - 4));
                    Object.assign(bar.style, { left: left + 'px', top: top + 'px', width: 'auto' });
                }
            }

            function insertAt(el, ch) {
                let s = el.selectionStart == null ? el.value.length : el.selectionStart;
                let en = el.selectionEnd == null ? s : el.selectionEnd;
                if (el.value && s === 0 && en === el.value.length) s = en = el.value.length; // tudo selecionado: acrescenta no fim
                el.setRangeText(ch, s, en, 'end');
                el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
            }

            function toggleSign(el) {
                commit(el);
                let t = el.value;
                t = t === '' ? '-' : t[0] === '-' ? t.slice(1) : '-' + t;
                el.value = t; el._mPrev = t;
                try { el.setSelectionRange(t.length, t.length); } catch (e) { /* ok */ }
                fire(el);
            }

            function onBarClick(e) {
                const b = e.target.closest('[data-act]');
                if (!b || !active) return;
                const el = active, act = b.getAttribute('data-act');
                if (act === 'clear') { el.value = ''; el._mPrev = ''; el._mExpr = false; clearInvalid(el); fire(el); }
                else if (act === 'sign') toggleSign(el);
                else insertAt(el, act);
                if (document.activeElement !== el) el.focus({ preventScroll: true });
            }

            // ---------- ligação dos eventos (um único lugar, sem atributos inline) ----------
            function init() {
                // 1) digitação (fase de captura: roda antes dos oninput que ainda existam no campo)
                document.addEventListener('input', e => {
                    if (e.__money) return;
                    const el = e.target, kind = kindOf(el);
                    if (!kind) return;
                    if (kind === 'money') onMoneyInput(el, e);
                    else if (kind === 'pct') onPctInput(el);
                    else onIntInput(el);
                }, true);

                // 2) colagem inteligente
                document.addEventListener('paste', e => {
                    const el = e.target;
                    if (kindOf(el) !== 'money') return;
                    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
                    e.preventDefault();
                    const v = parse(text);
                    if (v === null) { setInvalid(el, 'Não entendi o valor colado'); toast('Não entendi o valor colado.', 'error'); return; }
                    if (v < 0 && !isSigned(el)) { setInvalid(el, 'Este campo não aceita valor negativo'); toast('Este campo não aceita valor negativo.', 'error'); return; }
                    clearInvalid(el);
                    el.value = fmt(v); el._mPrev = el.value; el._mExpr = false;
                    try { el.setSelectionRange(el.value.length, el.value.length); } catch (err) { /* ok */ }
                    fire(el);
                }, true);

                // 3) Enter: fecha a conta e vai para o próximo campo (no último, envia o formulário)
                document.addEventListener('keydown', e => {
                    const el = e.target;
                    if (!kindOf(el) || e.key !== 'Enter' || e.isComposing) return;
                    if (!commit(el)) { e.preventDefault(); toast('Confira o valor: ' + (el.validationMessage || 'valor inválido') + '.', 'error'); return; }
                    if (el.hasAttribute('onkeydown')) return; // células do mês e caixa já tratam o Enter
                    if (el.form) {
                        const next = nextField(el);
                        if (next) { e.preventDefault(); next.focus(); }
                    } else { e.preventDefault(); el.blur(); }
                }, true);

                // 4) ao tocar: seleciona tudo para digitar por cima, teclado "Próximo/Concluir", barra de atalhos
                document.addEventListener('pointerdown', e => { if (kindOf(e.target)) setEnterHint(e.target); }, true);
                document.addEventListener('focusin', e => {
                    const el = e.target;
                    if (!kindOf(el)) return;
                    el._mPrev = el.value; el._mFocusVal = el.value; el._mOkVal = null; el._mExpr = false;
                    setEnterHint(el);
                    el._mSel = true;
                    const sel = () => { if (document.activeElement === el && el._mSel) { try { el.select(); } catch (err) { /* ok */ } } };
                    setTimeout(sel, 0); setTimeout(sel, 60); setTimeout(() => { el._mSel = false; }, 160);
                    showBar(el);
                }, true);
                document.addEventListener('mouseup', e => { if (e.target && e.target._mSel) e.preventDefault(); }, true);
                document.addEventListener('focusout', e => {
                    const el = e.target;
                    if (!kindOf(el)) return;
                    commit(el);
                    setTimeout(() => { if (!kindOf(document.activeElement)) hideBar(); else if (document.activeElement !== active) showBar(document.activeElement); }, 60);
                }, true);
                window.addEventListener('scroll', placeBar, true);
                window.addEventListener('resize', placeBar);
                if (window.visualViewport) { window.visualViewport.addEventListener('resize', placeBar); window.visualViewport.addEventListener('scroll', placeBar); }

                // 5) valor fechado: calcula a conta e pede confirmação se estiver muito acima do normal
                document.addEventListener('change', e => {
                    if (e.__moneyOk) return;
                    const el = e.target;
                    if (!kindOf(el)) return;
                    if (!commit(el)) { e.stopImmediatePropagation(); toast('Confira o valor: ' + (el.validationMessage || 'valor inválido') + '.', 'error'); return; }
                    if (kindOf(el) !== 'money' || el.form) return; // formulários confirmam ao enviar
                    const v = parse(el.value);
                    if (v === null || el._mOkVal === el.value) return;
                    const msg = outlierMessage(el, v);
                    if (!msg) return;
                    e.stopImmediatePropagation();
                    askOutlier(msg, () => {
                        el._mOkVal = el.value;
                        const ev = new Event('change', { bubbles: true });
                        ev.__moneyOk = true;
                        el.dispatchEvent(ev);
                    }, () => { el.value = el._mFocusVal || ''; el._mPrev = el.value; clearInvalid(el); try { el.focus(); } catch (err) { /* ok */ } });
                }, true);

                // 6) envio de formulário: mesma confirmação para valores muito acima do normal
                document.addEventListener('submit', e => {
                    if (e.__moneyOk) return;
                    const form = e.target;
                    if (!form.querySelectorAll) return;
                    const fields = form.querySelectorAll('[data-money]');
                    for (const el of fields) {
                        if (!commit(el)) { e.preventDefault(); e.stopImmediatePropagation(); el.focus(); return; }
                        const v = parse(el.value);
                        if (v === null || el._mOkVal === el.value) continue;
                        const msg = outlierMessage(el, v);
                        if (!msg) continue;
                        e.preventDefault(); e.stopImmediatePropagation();
                        askOutlier(msg, () => {
                            el._mOkVal = el.value;
                            if (form.requestSubmit) form.requestSubmit();
                            else { const ev = new Event('submit', { bubbles: true, cancelable: true }); ev.__moneyOk = true; form.dispatchEvent(ev); }
                        }, () => { try { el.focus(); } catch (err) { /* ok */ } });
                        return;
                    }
                }, true);

                // 7) botões rápidos (parcelas 1x/3x/6x/12x e +/−, juros 5/10/15/25%)
                document.addEventListener('click', e => {
                    const b = e.target.closest && e.target.closest('[data-qfor]');
                    if (!b) return;
                    const el = document.getElementById(b.getAttribute('data-qfor'));
                    if (!el) return;
                    let v;
                    if (b.hasAttribute('data-qset')) v = parseFloat(b.getAttribute('data-qset'));
                    else {
                        const cur = parseFloat(String(el.value).replace(',', '.'));
                        v = (Number.isFinite(cur) ? cur : parseFloat(el.getAttribute('min')) || 0) + parseFloat(b.getAttribute('data-qstep') || '0');
                    }
                    if (!Number.isFinite(v)) return;
                    el.value = String(v);
                    commit(el);
                    fire(el);
                });
            }

            init();
            return { parse, format: fmt, commit, _test: { classify, maskText, maskCents, evalExpression, parsePlain, outlierMessage } };
        })();

        // Juros em %: aceita vírgula ou ponto
        function parsePct(v) { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : 0; }
        function fmtPct(v) { return String(Number(v) || 0).replace('.', ','); }

        // Garante que todo valor em dinheiro guardado tenha exatamente 2 casas (corrige sobras como 0.30000000000000004)
        function snapMoneyFields(st) {
            const fix = (o, keys) => {
                if (!o || typeof o !== 'object') return;
                keys.forEach(k => {
                    if (o[k] === undefined || o[k] === null || o[k] === '') return;
                    const v = Money.snap(o[k]);
                    o[k] = Number.isFinite(v) ? v : 0;
                });
            };
            fix(st, ['initialBalance', 'reserveGoal']);
            (st.months || []).forEach(m => fix(m, ['parc1', 'parc2', 'cartao', 'despesas', 'adicional', 'retiradas', 'rendimentos']));
            (st.loans || []).forEach(l => fix(l, ['principal', 'exceptional', 'paid']));
            (st.loanPayments || []).forEach(x => fix(x, ['amount']));
            (st.entries || []).forEach(x => fix(x, ['amount']));
            (st.cardTransactions || []).forEach(x => fix(x, ['amount']));
            (st.futureEvents || []).forEach(x => fix(x, ['amount']));
            (st.yieldHistory || []).forEach(x => fix(x, ['diff', 'prevBalance', 'newBalance']));
        }

        // Registro de erros: nada some em silêncio. Fica no console e em window.__errorLog (últimos 50).
        const __errorLog = [];
        window.__errorLog = __errorLog;
        let __lastErrorToast = 0;
        function reportError(context, err, { toast = false } = {}) {
            const msg = err && err.message ? err.message : String(err);
            __errorLog.push({ t: new Date().toISOString(), context, msg, stack: err && err.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : '' });
            if (__errorLog.length > 50) __errorLog.shift();
            console.error('[FinançasPro] ' + context + ':', err);
            if (toast && Date.now() - __lastErrorToast > 15000) {
                __lastErrorToast = Date.now();
                try { showToast('Algo inesperado aconteceu. Se continuar, exporte um backup e recarregue a página.', 'error'); } catch (_) { /* o próprio aviso falhou: nada mais a fazer, evita laço de erros */ }
            }
        }
        window.reportError = reportError;
        window.addEventListener('error', (e) => {
            const m = String(e.message || '');
            if (!e.error || m.startsWith('ResizeObserver') || m === 'Script error.') return; // ruído de navegador/CDN
            reportError('Erro inesperado', e.error, { toast: true });
        });
        window.addEventListener('unhandledrejection', (e) => reportError('Promessa rejeitada', e.reason || 'sem detalhe', { toast: true }));

        // localStorage pode falhar (modo privado, cheio): registra uma vez por chave em vez de ignorar
        const __storageWarned = new Set();
        function storageSet(key, value) {
            try { localStorage.setItem(key, value); return true; }
            catch (e) { if (!__storageWarned.has(key)) { __storageWarned.add(key); reportError('Não foi possível gravar "' + key + '" no navegador', e); } return false; }
        }
        function storageGet(key) {
            try { return localStorage.getItem(key); }
            catch (e) { if (!__storageWarned.has('get:' + key)) { __storageWarned.add('get:' + key); reportError('Não foi possível ler "' + key + '" do navegador', e); } return null; }
        }

        // Desfazer leve: guarda uma "foto" por chave do estado e reaproveita (mesma string na memória)
        // tudo o que não mudou desde a foto anterior; ignora cliques que não alteraram nada.
        const UNDO_MAX_STEPS = 25;
        const UNDO_MAX_CHARS = 8000000; // ~16 MB de texto em memória no total
        const UNDO_VOLATILE_KEYS = new Set(['updatedAt', 'changesSinceBackup', 'lastBackupAt']);
        let undoStack = [];
        let charts = {};
        let loanMergeMode = false;
        let loanFilter = 'open';
        let loanSort = 'default';
        let loanGroupByPerson = false;
        let editingFutureEventId = null;
        let pendingMonthCellFocus = null;
        let confirmCleanupFn = null;

        function getTodayISO() {
            const now = new Date();
            return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        }

        function createZeroData() {
            const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
            const now = new Date();
            let year = now.getFullYear();
            let month = now.getMonth() + 1;
            const months = [];
            for (let i = 0; i < 12; i++) {
                months.push({
                    id: `${year}-${String(month).padStart(2, '0')}`,
                    label: `${monthNames[month - 1]}/${year}`,
                    parc1: 0, parc2: 0, adicional: 0, rendimentos: 0, despesas: 0, cartao: 0, retiradas: 0
                });
                month++;
                if (month > 12) { month = 1; year++; }
            }
            return {
                referenceDate: getTodayISO(),
                initialBalance: 0,
                reserveGoal: 0,
                months,
                loans: [],
                loanPayments: [],
                cardTransactions: [],
                cardImportBatches: [],
                cardRules: {},
                futureEvents: [],
                yieldHistory: [],
                auditLog: [],
                entries: [],
                autoReferenceDate: true,
                changesSinceBackup: 0,
                lastBackupAt: Date.now()
            };
        }

        // Garante consistência: pagamentos com data e "recebido" sempre igual à soma dos pagamentos
        function normalizeState(st) {
            snapMoneyFields(st);
            st.loans = st.loans || [];
            st.loanPayments = st.loanPayments || [];
            st.cardTransactions = st.cardTransactions || [];
            st.cardImportBatches = st.cardImportBatches || [];
            st.cardRules = st.cardRules || {};
            st.futureEvents = st.futureEvents || [];
            st.yieldHistory = st.yieldHistory || [];
            st.auditLog = st.auditLog || [];
            st.entries = st.entries || [];
            migrateCardCategories(st);
            // Coluna Rendimentos removida: valores existentes passam para Adicional (o caixa não muda)
            (st.months || []).forEach(m => {
                if (m.rendimentos) { m.adicional = Money.add((m.adicional || 0), m.rendimentos); }
                m.rendimentos = 0;
            });
            (st.entries || []).forEach(en => { if (en.field === 'rendimentos') en.field = 'adicional'; });
            (st.months || []).forEach(m => { if (typeof m.cartao !== 'number' || isNaN(m.cartao)) m.cartao = 0; });
            (st.months || []).forEach(m => {
                const sum = round2(st.cardTransactions.filter(t => t.monthId === m.id).reduce((acc, t) => acc + round2(t.amount || 0), 0));
                m.cartao = sum > 0 ? -Math.abs(sum) : 0;
            });
            if (typeof st.reserveGoal !== 'number' || isNaN(st.reserveGoal)) st.reserveGoal = 0;
            st.loanPayments.forEach(p => { if (!p.date) p.date = st.referenceDate || getTodayISO(); });
            st.loans.forEach(l => {
                const mine = st.loanPayments.filter(p => p.loanId === l.id);
                if (mine.length) l.paid = round2(mine.reduce((a, p) => a + round2(p.amount), 0));
            });
            if (!st.lastBackupAt) st.lastBackupAt = Date.now();
            if (st.autoReferenceDate === undefined) st.autoReferenceDate = true;
            if (st.autoReferenceDate) st.referenceDate = getTodayISO();
            return st;
        }

        function loadState() {
            try {
                const raw = localStorage.getItem(STORAGE_KEY);
                if (raw) {
                    const parsed = safeParseJSON(raw);
                    if (parsed && Array.isArray(parsed.months)) {
                        window.__loadedFromStorage = true;
                        return normalizeState({ ...createZeroData(), ...parsed });
                    }
                }
            } catch (err) {
                console.error('Erro ao ler localStorage:', err);
            }
            window.__loadedFromStorage = false;
            return createZeroData();
        }

        let appState = loadState();
        window.appState = appState;

        function setGlobalAppState(nextState) {
            appState = nextState;
            window.appState = nextState;
            return appState;
        }
        window.setGlobalAppState = setGlobalAppState;

        function saveState({ trackChange = true } = {}) {
            try {
                if (trackChange) {
                    appState.changesSinceBackup = (appState.changesSinceBackup || 0) + 1;
                    appState.updatedAt = new Date().toISOString();
                } else if (!appState.updatedAt) {
                    appState.updatedAt = new Date().toISOString();
                }
                window.appState = appState;
                try {
                    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
                } catch (quotaErr) {
                    // Armazenamento cheio: libera espaço (cópias antigas e histórico) e tenta de novo
                    freeLocalStorageSpace();
                    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
                    showToast('Armazenamento do navegador quase cheio: cópias antigas e parte do histórico foram removidas. Exporte um backup.', 'info');
                }
                if (typeof afterSaveHooks === 'function') afterSaveHooks();
                if (typeof window.scheduleSupabasePush === 'function' && trackChange) {
                    window.scheduleSupabasePush();
                }
                updateBackupReminderBanner();
            } catch (err) {
                console.error('Erro ao salvar no navegador:', err);
                showToast('Não foi possível salvar: o armazenamento do navegador está cheio. Exporte um backup e exclua faturas antigas.', 'error');
            }
        }

        // Libera espaço no navegador: mantém só as 2 cópias mais recentes e os 200 últimos registros do histórico
        function freeLocalStorageSpace() {
            try {
                const list = JSON.parse(localStorage.getItem('financas_pro_backups_v1') || '[]');
                if (Array.isArray(list) && list.length > 2) {
                    localStorage.setItem('financas_pro_backups_v1', JSON.stringify(list.slice(0, 2)));
                }
            } catch (e) { localStorage.removeItem('financas_pro_backups_v1'); }
            if (Array.isArray(appState.auditLog) && appState.auditLog.length > 200) appState.auditLog.length = 200;
        }

        function pushUndoSnapshot() {
            const prev = undoStack[undoStack.length - 1];
            const snap = {};
            let changed = !prev;
            let size = 0;
            for (const k of Object.keys(appState)) {
                let str = JSON.stringify(appState[k]);
                if (str === undefined) continue;
                if (prev && Object.prototype.hasOwnProperty.call(prev.keys, k) && prev.keys[k] === str) {
                    str = prev.keys[k]; // igual à foto anterior: reaproveita a mesma string (sem copiar)
                } else {
                    size += str.length;
                    if (!UNDO_VOLATILE_KEYS.has(k)) changed = true;
                }
                snap[k] = str;
            }
            if (prev) for (const k of Object.keys(prev.keys)) if (!(k in snap) && !UNDO_VOLATILE_KEYS.has(k)) changed = true;
            if (!changed) return; // nada mudou desde o último ponto de desfazer
            undoStack.push({ keys: snap, size });
            let total = undoStack.reduce((a, e) => a + e.size, 0);
            while (undoStack.length > UNDO_MAX_STEPS || (total > UNDO_MAX_CHARS && undoStack.length > 1)) {
                total -= undoStack.shift().size;
            }
            updateUndoButton();
        }

        function undoLastAction() {
            if (undoStack.length === 0) return;
            const entry = undoStack.pop();
            const restored = {};
            try {
                for (const k of Object.keys(entry.keys)) restored[k] = JSON.parse(entry.keys[k]);
            } catch (err) {
                reportError('Desfazer: não foi possível restaurar o estado', err);
                showToast('Não foi possível desfazer esta ação.', 'error');
                updateUndoButton();
                return;
            }
            appState = restored;
            window.appState = appState;
            logChange('Ação desfeita (Desfazer)');
            saveState({ trackChange: false });
            renderAll();
            showToast('Última ação desfeita.', 'info');
        }

        function updateUndoButton() {
            const btn = document.getElementById('undo-btn');
            if (btn) btn.disabled = undoStack.length === 0;
        }

        function updateBackupReminderBanner() {
            const banner = document.getElementById('backup-reminder-banner');
            if (!banner) return;
            const changes = appState.changesSinceBackup || 0;
            const days = (Date.now() - (appState.lastBackupAt || Date.now())) / 86400000;
            const need = changes >= 15 || (changes >= 3 && days >= 7);
            // Uma sincronização confirmada na nuvem também protege os dados.
            // Só ocultamos o lembrete enquanto a sessão estiver conectada e sem pendências.
            const cloudBackupActive = window.__cloudSyncHealthy === true;
            // Durante a verificação inicial, mantenha o aviso oculto para evitar
            // que ele pisque antes de sabermos se a nuvem já protege os dados.
            const initialCloudCheckPending = window.__backupReminderReady !== true;
            banner.classList.toggle('hidden', initialCloudCheckPending || !(need && !window.__fileBackupActive && !cloudBackupActive));
        }

        function dismissBackupReminder() {
            appState.changesSinceBackup = 0;
            appState.lastBackupAt = Date.now();
            saveState({ trackChange: false });
            updateBackupReminderBanner();
        }

        function markBackupDone() {
            appState.changesSinceBackup = 0;
            appState.lastBackupAt = Date.now();
            saveState({ trackChange: false });
            updateBackupReminderBanner();
        }

        // =========================================================================
        // 2. UTILITÁRIOS
        // =========================================================================
        function round2(n) { return Money.snap(n); }

        function formatBRL(val) {
            return (Number(val) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        }

        function formatDateBR(iso) {
            if (!iso || !iso.includes('-')) return iso || '-';
            const [y, m, d] = iso.split('-');
            return `${d}/${m}/${y}`;
        }

        function formatDateTimeNowBR() {
            return new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        }

        // Parse seguro de JSON importado: limite de tamanho e remoção de chaves perigosas
        function safeParseJSON(text) {
            if (typeof text !== 'string' || text.length > 5 * 1024 * 1024) throw new Error('Arquivo grande demais');
            const data = JSON.parse(text, (k, v) => (k === '__proto__' || k === 'constructor' || k === 'prototype') ? undefined : v);
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Formato inválido');
            return data;
        }

        // =========================================================================
        // DELEGAÇÃO DE EVENTOS
        // Os elementos declaram a ação em atributos data-on-<evento>, por exemplo
        // data-on-click="deleteLoan(3)". Um único ouvinte por tipo de evento, no <body>,
        // interpreta o texto SEM eval e chama a função global de mesmo nome.
        // Argumentos aceitos: textos entre aspas, números, true/false/null e os
        // símbolos this, this.value, this.checked, this.dataset.id e event.
        // Vários comandos podem ser separados por ";". O ouvinte fica no <body> (e não
        // no document) para manter a ordem original em relação aos ouvintes globais.
        // =========================================================================
        const EventActions = (() => {
            const EVENT_TYPES = ['click', 'change', 'input', 'submit', 'keydown'];
            const SYMBOLS = {
                'this': (el) => el,
                'this.value': (el) => el.value,
                'this.checked': (el) => el.checked,
                'this.dataset.id': (el) => el.dataset.id,
                'event': (el, ev) => ev
            };
            const LITERALS = { 'true': true, 'false': false, 'null': null };
            const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
            const parsed = new Map();

            function splitTopLevel(text, separator) {
                const parts = [];
                let quote = null;
                let current = '';
                for (let i = 0; i < text.length; i++) {
                    const ch = text[i];
                    if (quote) {
                        current += ch;
                        if (ch === '\\') current += text[++i] || '';
                        else if (ch === quote) quote = null;
                    } else if (ch === '"' || ch === "'") {
                        quote = ch;
                        current += ch;
                    } else if (ch === separator) {
                        parts.push(current);
                        current = '';
                    } else {
                        current += ch;
                    }
                }
                parts.push(current);
                return parts;
            }

            function parseArgument(raw) {
                const token = raw.trim();
                if (has(SYMBOLS, token)) return SYMBOLS[token];
                if (has(LITERALS, token)) return () => LITERALS[token];
                if (/^-?\d+(\.\d+)?$/.test(token)) {
                    const number = Number(token);
                    return () => number;
                }
                const quote = token[0];
                if ((quote === "'" || quote === '"') && token.length >= 2 && token[token.length - 1] === quote) {
                    const text = token.slice(1, -1).replace(/\\(.)/g, '$1');
                    return () => text;
                }
                throw new Error('Argumento de ação não suportado: ' + token);
            }

            function parseCommand(statement) {
                const match = /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/.exec(statement);
                if (!match) throw new Error('Ação inválida: ' + statement);
                const inner = match[2].trim();
                return { name: match[1], args: inner === '' ? [] : splitTopLevel(inner, ',').map(parseArgument) };
            }

            function parse(spec) {
                let commands = parsed.get(spec);
                if (!commands) {
                    commands = splitTopLevel(spec, ';').map(t => t.trim()).filter(Boolean).map(parseCommand);
                    parsed.set(spec, commands);
                }
                return commands;
            }

            function run(el, event, spec) {
                for (const { name, args } of parse(spec)) {
                    const fn = window[name];
                    if (typeof fn !== 'function') throw new Error('Ação desconhecida: ' + name);
                    fn(...args.map(resolve => resolve(el, event)));
                }
            }

            function dispatch(event) {
                const attr = 'data-on-' + event.type;
                const chain = [];
                for (let el = event.target; el && el.nodeType === 1; el = el.parentElement) {
                    if (el.hasAttribute(attr)) chain.push(el);
                }
                for (const el of chain) {
                    try {
                        run(el, event, el.getAttribute(attr));
                    } catch (err) {
                        setTimeout(() => { throw err; }); // chega ao tratador global de erros, como antes
                    }
                    if (event.cancelBubble) break; // respeita stopPropagation()
                }
            }

            EVENT_TYPES.forEach(type => document.body.addEventListener(type, dispatch));
            return { parse };
        })();

        // Ações de interface que antes eram trechos de código dentro dos atributos HTML.
        function onBankInputKeydown(event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                applyBankReconciliation();
            }
        }
        function writeBackupFileAndRefresh() {
            return writeBackupFile().then(() => renderBackupModal());
        }
        function toggleNextSiblingHidden(el) {
            el.nextElementSibling.classList.toggle('hidden');
        }
        function changeDueFromAlertRow(button) {
            changeDueFromAlert(button.dataset.id, button.previousElementSibling.value);
        }
        function focusField(id) {
            const el = document.getElementById(id);
            el.closest('details')?.setAttribute('open', '');
            el.focus();
        }

        function esc(s) {
            return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        function showToast(message, type = 'success') {
            const container = document.getElementById('toast-container');
            const colors = { success: 'bg-emerald-600 text-white', error: 'bg-rose-600 text-white', info: 'bg-indigo-600 text-white' };
            const el = document.createElement('div');
            el.className = `pointer-events-auto px-4 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all duration-300 ${colors[type] || colors.success}`;
            el.innerHTML = `<i class="ph-bold ph-info text-base"></i><span>${esc(message)}</span>`;
            container.appendChild(el);
            setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 3600);
        }

        function closeConfirmModal() {
            const fn = confirmCleanupFn;
            confirmCleanupFn = null;
            if (typeof fn === 'function') {
                fn();
            } else {
                const modal = document.getElementById('confirm-modal');
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
        }

        function openConfirmModal(title, message, onConfirm) {
            const modal = document.getElementById('confirm-modal');
            document.getElementById('confirm-title').textContent = title;
            document.getElementById('confirm-message').textContent = message;
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            const okBtn = document.getElementById('confirm-ok');
            const cancelBtn = document.getElementById('confirm-cancel');
            const cleanup = () => {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
                okBtn.onclick = null;
                cancelBtn.onclick = null;
                confirmCleanupFn = null;
            };
            confirmCleanupFn = cleanup;
            okBtn.onclick = () => { cleanup(); onConfirm(); };
            cancelBtn.onclick = cleanup;
        }

        // =========================================================================
        // 3. MOTOR DE CÁLCULO (com datas de empréstimos e pagamentos)
        // =========================================================================
        function calculateFinancialMetrics() {
            const refDate = appState.referenceDate || getTodayISO();
            const refMonthId = refDate.slice(0, 7);

            let runningAcc = round2(appState.initialBalance || 0);
            let accUpToRef = runningAcc;
            let foundRefOrPast = false;
            let totalYieldAll = 0;

            // Lançamentos datados: contam no caixa de hoje só se a data for <= Data Ref.
            const datedMap = {};
            let datedAfterRefInPast = 0;
            (appState.entries || []).forEach(en => {
                const mid = (en.date || '').slice(0, 7);
                const amt = round2(en.amount || 0);
                datedMap[mid + '|' + en.field] = Money.add((datedMap[mid + '|' + en.field] || 0), amt);
                if ((en.date || '') > refDate && mid <= refMonthId) datedAfterRefInPast = Money.add(datedAfterRefInPast, amt);
            });
            const dated = (id, f) => datedMap[id + '|' + f] || 0;

            const computedMonths = appState.months.map(m => {
                const parc1 = Money.add((m.parc1 || 0), dated(m.id, 'parc1'));
                const parc2 = Money.add((m.parc2 || 0), dated(m.id, 'parc2'));
                const adicional = Money.add((m.adicional || 0), dated(m.id, 'adicional'));
                const rendimentos = Money.add((m.rendimentos || 0), dated(m.id, 'rendimentos'));
                const despesas = Money.add((m.despesas || 0), dated(m.id, 'despesas'));
                const cartao = round2(m.cartao || 0);
                const retiradas = Money.add((m.retiradas || 0), dated(m.id, 'retiradas'));

                const totalIn = Money.add(parc1, parc2, adicional, rendimentos);
                const totalOut = Money.add(Math.abs(despesas), Math.abs(cartao), Math.abs(retiradas));
                const prevAccumulated = runningAcc;
                const monthBalance = Money.add(parc1, parc2, adicional, rendimentos, despesas, cartao, retiradas);
                runningAcc = Money.add(runningAcc, monthBalance);
                totalYieldAll = Money.add(totalYieldAll, rendimentos);
                const baseForYield = prevAccumulated > 0 ? prevAccumulated : (runningAcc - rendimentos > 0 ? runningAcc - rendimentos : 0);
                const yieldPct = baseForYield > 0 && rendimentos !== 0 ? round2((rendimentos / baseForYield) * 100) : null;

                const isCurrentOrPast = m.id <= refMonthId;
                if (isCurrentOrPast) { accUpToRef = runningAcc; foundRefOrPast = true; }

                return { ...m, parc1, parc2, adicional, rendimentos, despesas, cartao, retiradas, totalIn, totalOut, monthBalance, prevAccumulated, accumulated: runningAcc, yieldPct, isCurrentOrPast };
            });

            if (!foundRefOrPast && computedMonths.length > 0) accUpToRef = round2(appState.initialBalance || 0);
            accUpToRef = Money.sub(accUpToRef, datedAfterRefInPast);
            const futureMonthsNet = Money.sub(runningAcc, accUpToRef);

            // ---- Empréstimos: considera a data do empréstimo e a data de cada pagamento ----
            const payments = appState.loanPayments || [];
            let totalPrincipalLoaned = 0, totalInterestExpected = 0, totalLoansGross = 0, totalLoansPaid = 0, totalLoansRemaining = 0;
            let principalOutToday = 0, paidToday = 0, receivableToday = 0, interestActive = 0, futureLoansGain = 0;

            const computedLoans = (appState.loans || []).map((l, origIdx) => {
                const principal = round2(l.principal || 0);
                const interestRate = Number(l.interestRate) || 0;
                const interestAmount = round2(principal * (interestRate / 100));
                const exceptional = round2(l.exceptional || 0);
                const totalDue = Money.add(principal, interestAmount, exceptional);
                const paid = round2(l.paid || 0);
                const remaining = round2(Math.max(0, totalDue - paid));

                // Empréstimo só afeta o caixa a partir da sua data (sem data = vale desde sempre)
                const isFuture = !!(l.date && l.date > refDate);

                // Recebimentos considerados: apenas os com data <= data de referência
                const loanPays = payments.filter(p => p.loanId === l.id);
                let paidAsOf = loanPays.length
                    ? loanPays.filter(p => !p.date || p.date <= refDate).reduce((a, p) => a + round2(p.amount), 0)
                    : paid;
                paidAsOf = isFuture ? 0 : round2(Math.min(paidAsOf, totalDue));
                const remainingToday = isFuture ? 0 : round2(Math.max(0, totalDue - paidAsOf));

                totalPrincipalLoaned = Money.add(totalPrincipalLoaned, principal);
                totalInterestExpected = Money.add(totalInterestExpected, interestAmount);
                totalLoansGross = Money.add(totalLoansGross, totalDue);
                totalLoansPaid = Money.add(totalLoansPaid, paid);
                totalLoansRemaining = Money.add(totalLoansRemaining, remaining);

                if (isFuture) {
                    futureLoansGain = Money.add(futureLoansGain, Money.sub(totalDue, principal));
                } else {
                    principalOutToday = Money.add(principalOutToday, principal);
                    paidToday = Money.add(paidToday, paidAsOf);
                    receivableToday = Money.add(receivableToday, remainingToday);
                    interestActive = Money.add(interestActive, interestAmount);
                }

                let status = 'Em aberto';
                let badgeClass = 'text-amber-700 dark:text-amber-400';
                if (isFuture) {
                    status = 'Futuro';
                    badgeClass = 'text-slate-500 dark:text-slate-400';
                } else if (principal === 0 && totalDue === 0) {
                    status = 'Sem valor';
                    badgeClass = 'text-slate-500 dark:text-slate-400';
                } else if (remainingToday <= 0.005) {
                    status = 'Quitado';
                    badgeClass = 'text-emerald-700 dark:text-emerald-400';
                } else if (l.dueDate && l.dueDate < refDate) {
                    status = 'Atrasado';
                    badgeClass = 'text-rose-600 dark:text-rose-400 font-semibold';
                } else if (paidAsOf > 0) {
                    status = 'Parcial';
                    badgeClass = 'text-slate-700 dark:text-slate-300';
                }

                return { ...l, origIdx, principal, interestRate, interestAmount, exceptional, totalDue, paid, remaining, paidAsOf, remainingToday, isFuture, status, badgeClass };
            });

            const cashToday = Money.add(Money.sub(accUpToRef, principalOutToday), paidToday);
            const netWorthToday = Money.add(cashToday, receivableToday);

            const activeFutureEventsTotal = round2(
                (appState.futureEvents || []).filter(e => e.active).reduce((acc, e) => acc + round2(e.amount || 0), 0)
            );

            const projectedTotal = Money.add(netWorthToday, futureMonthsNet, futureLoansGain, activeFutureEventsTotal);

            return {
                refDate, refMonthId, computedMonths, accUpToRef, futureMonthsNet, totalYieldAll,
                computedLoans, totalPrincipalLoaned, totalInterestExpected, totalLoansGross, totalLoansPaid, totalLoansRemaining,
                principalOutToday, paidToday, receivableToday, interestActive, futureLoansGain,
                cashToday, netWorthToday, activeFutureEventsTotal, projectedTotal
            };
        }

        // =========================================================================
        // 4. RENDERIZAÇÃO
        // =========================================================================
        function renderAll() {
            const m = calculateFinancialMetrics();
            document.getElementById('reference-date-input').value = m.refDate;
            const refBtn = document.getElementById('ref-today-btn');
            if (appState.autoReferenceDate) {
                refBtn.textContent = 'Auto';
                refBtn.title = 'A data de referência acompanha o dia atual';
                refBtn.className = 'px-2 py-0.5 rounded-lg text-xs font-bold transition text-emerald-600 dark:text-emerald-400 border border-slate-200 cursor-default';
            } else {
                refBtn.textContent = 'Hoje';
                refBtn.title = 'Data manual (simulação). Clique para voltar ao dia atual';
                refBtn.className = 'px-2 py-0.5 rounded-lg text-xs font-bold transition bg-amber-500 hover:bg-amber-600 text-white';
            }
            const initBalEl = document.getElementById('initial-balance-input'); if (initBalEl) initBalEl.value = fmtIn(appState.initialBalance || 0);
            const loansCount = m.computedLoans.filter(l => !l.isFuture && l.remainingToday > 0.005).length;
            document.querySelectorAll('.loans-count-badge').forEach(b => {
                b.textContent = loansCount;
                if (b.dataset.hideZero) b.classList.toggle('hidden', loansCount === 0);
            });

            // Partes que aparecem em todas as telas: sempre atualizadas
            const hdrCashChip = document.getElementById('header-scroll-cash-val');
            if (hdrCashChip) hdrCashChip.textContent = formatBRL(m.cashToday);
            renderDueAlerts(m);
            updateUndoButton();
            updateBackupReminderBanner();

            // Conteúdo das abas: só a aba aberta é desenhada agora; as demais ficam marcadas e
            // são desenhadas quando você abrir (veja switchTab). Evita redesenhar tabelas escondidas.
            const active = getActiveTabName();
            Object.keys(TAB_RENDERERS).forEach(tab => {
                if (tab === active) renderTab(tab, m); else dirtyTabs.add(tab);
            });
        }

        // ----- Renderização por aba -----
        const TAB_RENDERERS = {
            painel: (m) => renderDashboard(m),
            controle: (m) => { renderMonthlyTable(m); renderDatedEntries(m); },
            emprestimos: (m) => { renderLoansTable(m); renderAuditLog(); updateMergeBar(); },
            cartoes: () => { if (typeof renderCardsTab === 'function') renderCardsTab(); },
            graficos: (m) => renderCharts(m),
            guia: () => {}
        };
        const dirtyTabs = new Set();

        function getActiveTabName() {
            const v = document.querySelector('.tab-view:not(.hidden)');
            return v ? v.id.replace('view-', '') : 'painel';
        }

        function renderTab(tab, m) {
            const fn = TAB_RENDERERS[tab];
            if (!fn) return;
            try {
                fn(m || calculateFinancialMetrics());
            } catch (err) {
                reportError('Desenhar a aba "' + tab + '"', err, { toast: true });
            }
            dirtyTabs.delete(tab);
        }

        function renderDashboard(m) {
            const refMonthObj = m.computedMonths.find(x => x.id === m.refMonthId) || m.computedMonths[m.computedMonths.length - 1];
            const refLabel = refMonthObj ? refMonthObj.label : m.refMonthId;

            const cashEl = document.getElementById('kpi-cash-today');
            cashEl.textContent = formatBRL(m.cashToday);
            cashEl.className = `mt-1 text-4xl font-semibold tracking-tight tabular-nums ${m.cashToday < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'}`;
            document.getElementById('kpi-cash-today-sub').textContent = `Disponível em conta até ${refLabel}`;

            document.getElementById('kpi-loans-receivable').textContent = formatBRL(m.receivableToday);
            document.getElementById('kpi-loans-sub').textContent = `Principal (${formatBRL(m.principalOutToday)}) + Juros`;

            document.getElementById('kpi-net-worth-today').textContent = formatBRL(m.netWorthToday);
            document.getElementById('kpi-projected-total').textContent = formatBRL(m.projectedTotal);

            renderReserveGoal(m);

            document.getElementById('comp-reserve-title').textContent = `Acumulado Reserva (até ${refLabel})`;
            document.getElementById('comp-monthly-acc').textContent = formatBRL(m.accUpToRef);
            document.getElementById('comp-loans-out').textContent = `-${formatBRL(m.principalOutToday)}`;
            document.getElementById('comp-loans-in').textContent = `+${formatBRL(m.paidToday)}`;
            document.getElementById('comp-cash-total').textContent = formatBRL(m.cashToday);
            document.getElementById('comp-loans-interest-sub').textContent = `Inclui ${formatBRL(m.interestActive)} de juros previstos`;
            document.getElementById('comp-loans-receivable').textContent = formatBRL(m.receivableToday);
            document.getElementById('comp-net-worth').textContent = formatBRL(m.netWorthToday);
            document.getElementById('comp-future-months-sub').textContent = `Movimentações em meses posteriores a ${refLabel}`;
            document.getElementById('comp-future-months').textContent = formatBRL(m.futureMonthsNet);
            document.getElementById('comp-future-loans').textContent = formatBRL(m.futureLoansGain);
            document.getElementById('comp-future-events').textContent = formatBRL(m.activeFutureEventsTotal);
            document.getElementById('comp-projected-total').textContent = formatBRL(m.projectedTotal);
            document.getElementById('future-months-net-badge').textContent = `Meses futuros: ${formatBRL(m.futureMonthsNet)}`;

            renderYieldHistoryList();
            renderFutureEventsList();

            previewReconciliationDiff();
        }

        function renderMonthlyTable(m) {
            const tbody = document.getElementById('monthly-table-body');
            const mobileView = document.getElementById('monthly-mobile-view');
            const mobileTotals = document.getElementById('monthly-mobile-totals');
            let sumParc1 = 0, sumParc2 = 0, sumAdic = 0, sumDesp = 0, sumCard = 0, sumRet = 0, sumNet = 0;

            const monthRows = m.computedMonths.map((row, idx) => {
                sumParc1 = Money.add(sumParc1, row.parc1);
                sumParc2 = Money.add(sumParc2, row.parc2);
                sumAdic = Money.add(sumAdic, row.adicional);
                sumDesp = Money.add(sumDesp, row.despesas);
                sumCard = Money.add(sumCard, row.cartao);
                sumRet = Money.add(sumRet, row.retiradas);
                sumNet = Money.add(sumNet, row.monthBalance);
                return { row, idx };
            });

            // Desktop: tabela original preservada, inclusive navegação por Enter/Tab.
            tbody.innerHTML = monthRows.map(({ row, idx }) => {
                const isRefMonth = row.id === m.refMonthId;
                const rowBg = isRefMonth ? 'is-ref-row bg-slate-100 dark:bg-slate-800'
                    : !row.isCurrentOrPast ? 'bg-slate-50/50 dark:bg-slate-900/40 text-slate-500 dark:text-slate-400' : '';

                return `
                    <tr class="${rowBg} hover:bg-slate-50 dark:hover:bg-slate-800/50 transition">
                        <td class="py-2.5 px-3 font-medium whitespace-nowrap">
                            <div class="flex items-center gap-1.5">
                                <span>${esc(row.label)}</span>
                                ${isRefMonth ? '<span class="text-xs font-medium text-indigo-600 dark:text-indigo-400">Atual</span>' : ''}
                                ${!row.isCurrentOrPast ? '<span class="text-xs text-slate-500 dark:text-slate-400">Futuro</span>' : ''}
                            </div>
                        </td>
                        ${renderEditableMonthCell(idx, 'parc1', row.parc1)}
                        ${renderEditableMonthCell(idx, 'parc2', row.parc2)}
                        ${renderEditableMonthCell(idx, 'adicional', row.adicional)}
                        ${renderEditableMonthCell(idx, 'despesas', row.despesas, 'text-rose-600 dark:text-rose-400')}
                        <td class="py-1.5 px-1.5 text-right whitespace-nowrap">
                            <button type="button" data-on-click="openMonthCardDetails('${esc(row.id)}')" title="Clique para ver ou importar faturas de ${esc(row.label)}" class="inline-flex items-center justify-end gap-1 w-24 tabular-nums text-xs px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold transition">
                                <span>${fmtIn(row.cartao)}</span>
                                <i class="ph-bold ph-credit-card text-xs opacity-75"></i>
                            </button>
                        </td>
                        ${renderEditableMonthCell(idx, 'retiradas', row.retiradas, 'text-amber-600 dark:text-amber-400')}
                        <td class="py-2.5 px-3 text-right tabular-nums font-semibold whitespace-nowrap ${row.monthBalance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${formatBRL(row.monthBalance)}</td>
                        <td class="py-2.5 px-3 text-right tabular-nums font-semibold whitespace-nowrap text-slate-900 dark:text-white">${formatBRL(row.accumulated)}</td>
                        <td class="py-2.5 px-2 text-center">
                            <button type="button" data-on-click="deleteMonthRow(${idx})" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Excluir mês"><i class="ph-bold ph-trash"></i></button>
                        </td>
                    </tr>
                `;
            }).join('');

            // Mobile: cartões mensais recolhíveis. Mantém aberto o mês que já estava expandido
            // quando uma edição provoca nova renderização.
            const openMobileMonths = new Set(
                Array.from(mobileView.querySelectorAll('details[open][data-month-accordion]'))
                    .map(el => el.dataset.monthAccordion)
            );
            mobileView.innerHTML = monthRows.map(({ row, idx }) => {
                const isRefMonth = row.id === m.refMonthId;
                const statusBadge = isRefMonth
                    ? '<span class="text-xs font-medium text-indigo-600 dark:text-indigo-400">Mês atual</span>'
                    : !row.isCurrentOrPast
                        ? '<span class="text-xs text-slate-500 dark:text-slate-400">Futuro</span>'
                        : '<span class="text-xs text-slate-400">Realizado</span>';
                const balanceClass = row.monthBalance >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
                const accumulatedClass = row.accumulated >= 0 ? 'text-slate-900 dark:text-white' : 'text-rose-600 dark:text-rose-400';
                const input = (field, label, value, tone = '') => `
                    <label class="min-w-0">
                        <span class="monthly-card-label ${tone}">${label}</span>
                        <input type="text" inputmode="decimal" autocomplete="off" data-money${(field === 'despesas' || field === 'retiradas') ? '' : '="signed"'}
                            data-month-card-cell="${idx}:${field}" data-money-ref="month" value="${fmtIn(value)}"
                            data-on-change="updateMonthField(${idx}, '${field}', this.value)" aria-label="${label} de ${esc(row.label)}"
                            class="monthly-card-input ${tone}">
                    </label>`;
                return `
                    <details class="monthly-card monthly-card-accordion ${isRefMonth ? 'is-reference' : ''} ${!row.isCurrentOrPast ? 'is-future' : ''}"
                        data-month-accordion="${esc(row.id)}" ${openMobileMonths.has(String(row.id)) ? 'open' : ''}>
                        <summary class="monthly-card-summary flex items-center justify-between gap-3 px-4 py-3">
                            <div class="min-w-0 flex-1">
                                <div class="flex flex-wrap items-center gap-2">
                                    <h3 class="text-base font-semibold text-slate-900 dark:text-white">${esc(row.label)}</h3>
                                    ${statusBadge}
                                </div>
                                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs">
                                    <span class="text-slate-500 dark:text-slate-400">Saldo: <strong class="tabular-nums ${balanceClass}">${formatBRL(row.monthBalance)}</strong></span>
                                    <span class="text-slate-500 dark:text-slate-400">Acumulado: <strong class="tabular-nums ${accumulatedClass}">${formatBRL(row.accumulated)}</strong></span>
                                </div>
                            </div>
                            <span class="monthly-card-chevron shrink-0 flex items-center justify-center w-9 h-9 rounded-full text-slate-500 dark:text-slate-300" aria-hidden="true">
                                <i class="ph-bold ph-caret-down"></i>
                            </span>
                        </summary>
                        <div class="border-t border-slate-100 dark:border-slate-800">
                        <div class="grid grid-cols-2 gap-3 px-4 pt-3">
                            <div class="py-1">
                                <span class="block text-xs text-slate-500 dark:text-slate-400">Saldo do mês</span>
                                <strong class="block mt-1 text-base font-semibold tabular-nums ${balanceClass}">${formatBRL(row.monthBalance)}</strong>
                            </div>
                            <div class="py-1">
                                <span class="block text-xs text-slate-500 dark:text-slate-400">Acumulado</span>
                                <strong class="block mt-1 text-base font-semibold tabular-nums ${accumulatedClass}">${formatBRL(row.accumulated)}</strong>
                            </div>
                        </div>
                        <div class="p-3 space-y-3">
                            <section>
                                <h4 class="monthly-card-section-title">Entradas</h4>
                                <div class="grid grid-cols-2 gap-2">
                                    ${input('parc1', '1ª parcela', row.parc1, 'sem-in')}
                                    ${input('parc2', '2ª parcela', row.parc2, 'sem-in')}
                                    ${input('adicional', 'Adicional', row.adicional, 'sem-in')}
                                </div>
                            </section>
                            <section>
                                <h4 class="monthly-card-section-title">Saídas</h4>
                                <div class="grid grid-cols-2 gap-2">
                                    ${input('despesas', 'Despesas', row.despesas, 'sem-out')}
                                    <div class="min-w-0">
                                        <span class="monthly-card-label">Cartão</span>
                                        <button type="button" data-on-click="openMonthCardDetails('${esc(row.id)}')" aria-label="Ver ou importar faturas de ${esc(row.label)}" class="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 rounded-xl border border-slate-300 dark:border-slate-700 border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 dark:bg-purple-950/30 text-slate-700 dark:text-slate-200 font-semibold text-sm">
                                            <span class="tabular-nums">${fmtIn(row.cartao)}</span><i class="ph-bold ph-credit-card"></i>
                                        </button>
                                    </div>
                                    ${input('retiradas', 'Retiradas', row.retiradas, 'sem-warn')}
                                </div>
                            </section>
                        </div>
                        <div class="flex items-center justify-between gap-3 px-3 py-2 border-t border-slate-100 dark:border-slate-800">
                            <span class="text-xs text-slate-500 dark:text-slate-400">Edite os campos diretamente</span>
                            <button type="button" data-on-click="deleteMonthRow(${idx})" class="inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold" aria-label="Excluir ${esc(row.label)}">
                                <i class="ph-bold ph-trash"></i> Excluir mês
                            </button>
                        </div>
                        </div>
                    </details>
                `;
            }).join('');

            // Celular: só 3 meses futuros, até tocar em "Ver todos"
            const future = [...mobileView.querySelectorAll('.monthly-card.is-future')];
            if (future.length > 3) {
                future.slice(3).forEach(el => { el.hidden = !showAllMonths; });
                const more = document.createElement('button');
                more.type = 'button';
                more.className = 'more-months';
                more.textContent = showAllMonths ? 'Mostrar menos meses' : `Ver todos (+${future.length - 3} meses)`;
                more.onclick = () => { showAllMonths = !showAllMonths; future.slice(3).forEach(el => { el.hidden = !showAllMonths; }); more.textContent = showAllMonths ? 'Mostrar menos meses' : `Ver todos (+${future.length - 3} meses)`; };
                mobileView.appendChild(more);
            }

            const finalAcc = m.computedMonths.length > 0 ? m.computedMonths[m.computedMonths.length - 1].accumulated : appState.initialBalance;
            const totals = [
                ['1ª parcela', sumParc1, 'sem-in'], ['2ª parcela', sumParc2, 'sem-in'], ['Adicional', sumAdic, 'sem-in'],
                ['Despesas', sumDesp, 'sem-out'], ['Cartão', sumCard, 'text-slate-700 dark:text-slate-200'],
                ['Retiradas', sumRet, 'sem-warn'], ['Saldo líquido dos meses', sumNet, sumNet >= 0 ? 'sem-in' : 'sem-out'],
                ['Acumulado final', finalAcc, finalAcc >= 0 ? 'text-slate-900 dark:text-slate-100' : 'sem-out']
            ];
            mobileTotals.innerHTML = `
                <section class="border-t border-slate-200 dark:border-slate-800">
                    <div class="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                        <h3 class="text-sm font-semibold text-slate-900 dark:text-slate-100">Resumo geral do controle</h3>
                        <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Totais de todos os meses exibidos</p>
                    </div>
                    ${totals.map(([label, value, cls]) => `<div class="monthly-total-item"><span class="text-slate-600 dark:text-slate-300">${label}</span><strong class="tabular-nums font-semibold ${cls}">${formatBRL(value)}</strong></div>`).join('')}
                </section>`;

            if (pendingMonthCellFocus) {
                const target = document.querySelector(`[data-month-cell="${pendingMonthCellFocus.idx}:${pendingMonthCellFocus.field}"]`);
                pendingMonthCellFocus = null;
                if (target) setTimeout(() => { target.focus(); target.select(); }, 0);
            }

            document.getElementById('monthly-table-foot').innerHTML = `
                <tr>
                    <td class="py-3 px-3 text-xs">Totais</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs">${formatBRL(sumParc1)}</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs">${formatBRL(sumParc2)}</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs">${formatBRL(sumAdic)}</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs text-rose-600 dark:text-rose-400">${formatBRL(sumDesp)}</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs text-slate-700 dark:text-slate-200">${formatBRL(sumCard)}</td>
                    <td class="py-3 px-2 text-right tabular-nums text-xs text-amber-600 dark:text-amber-400">${formatBRL(sumRet)}</td>
                    <td class="py-3 px-3 text-right tabular-nums text-xs ${sumNet >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${formatBRL(sumNet)}</td>
                    <td class="py-3 px-3 text-right tabular-nums text-xs text-indigo-600 dark:text-indigo-400">${formatBRL(finalAcc)}</td>
                    <td></td>
                </tr>
            `;
        }

        const MONTH_FIELDS = ['parc1', 'parc2', 'adicional', 'despesas', 'retiradas'];

        function handleMonthCellKeydown(e, idx, field) {
            if (e.key === 'Enter' || e.key === 'Tab') {
                const fi = MONTH_FIELDS.indexOf(field);
                let nextIdx = idx;
                let nextFi = e.shiftKey && e.key === 'Tab' ? fi - 1 : fi + 1;
                if (nextFi >= MONTH_FIELDS.length) { nextFi = 0; nextIdx = idx + 1; }
                else if (nextFi < 0) { nextFi = MONTH_FIELDS.length - 1; nextIdx = idx - 1; }
                if (nextIdx >= 0 && nextIdx < appState.months.length) {
                    pendingMonthCellFocus = { idx: nextIdx, field: MONTH_FIELDS[nextFi] };
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.target.blur();
                        setTimeout(() => {
                            if (pendingMonthCellFocus) {
                                const el = document.querySelector(`[data-month-cell="${pendingMonthCellFocus.idx}:${pendingMonthCellFocus.field}"]`);
                                pendingMonthCellFocus = null;
                                if (el) { el.focus(); el.select(); }
                            }
                        }, 0);
                        return;
                    }
                }
                return;
            }
        }

        function renderEditableMonthCell(idx, field, value, extraClass = '') {
            return `
                <td class="py-1.5 px-1.5 text-right">
                    <input type="text" inputmode="decimal" autocomplete="off" data-month-cell="${idx}:${field}" ${(field === 'despesas' || field === 'retiradas') ? 'data-money' : 'data-money="signed"'} data-on-keydown="handleMonthCellKeydown(event, ${idx}, '${field}')" value="${fmtIn(value)}"
                        data-on-change="updateMonthField(${idx}, '${field}', this.value)"
                        class="w-24 text-right tabular-nums text-xs px-2 py-1 rounded-lg bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-indigo-500 focus:outline-none transition ${extraClass}">
                </td>
            `;
        }

        function renderLoansTable(m) {
            document.getElementById('loans-kpi-principal').textContent = formatBRL(m.totalPrincipalLoaned);
            document.getElementById('loans-kpi-interest').textContent = formatBRL(m.totalInterestExpected);
            document.getElementById('loans-kpi-total').textContent = formatBRL(m.totalLoansGross);
            document.getElementById('loans-kpi-paid').textContent = formatBRL(m.paidToday);
            document.getElementById('loans-kpi-remaining').textContent = formatBRL(m.receivableToday);

            if (m.computedLoans.length < 2) loanMergeMode = false;

            renderLoansByPersonPanel(m);

            document.querySelectorAll('.loan-filter-btn').forEach(btn => {
                const active = btn.dataset.filter === loanFilter;
                btn.className = active
                    ? 'loan-filter-btn px-2.5 py-1.5 rounded-md bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100 transition'
                    : 'loan-filter-btn px-2.5 py-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition';
            });

            let filtered = m.computedLoans.filter(l => {
                if (loanFilter === 'open') return !l.isFuture && l.remainingToday > 0.005;
                if (loanFilter === 'overdue') return l.status === 'Atrasado';
                if (loanFilter === 'paid') return l.status === 'Quitado';
                return true;
            });

            if (loanSort === 'due') {
                filtered = [...filtered].sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
            } else if (loanSort === 'remaining') {
                filtered = [...filtered].sort((a, b) => (b.isFuture ? b.totalDue : b.remainingToday) - (a.isFuture ? a.totalDue : a.remainingToday));
            } else if (loanSort === 'name') {
                filtered = [...filtered].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
            }

            const tbody = document.getElementById('loans-table-body');
            if (filtered.length === 0) {
                tbody.innerHTML = `<tr><td colspan="12" class="py-6 text-center text-slate-400 italic">${m.computedLoans.length === 0 ? 'Nenhum empréstimo cadastrado ainda. Use o formulário acima para adicionar.' : 'Nenhum empréstimo encontrado para este filtro.'}</td></tr>`;
            } else {
                tbody.innerHTML = filtered.map((loan) => {
                    const idx = loan.origIdx;
                    const shownPaid = loan.isFuture ? 0 : loan.paidAsOf;
                    const shownRemaining = loan.isFuture ? loan.totalDue : loan.remainingToday;
                    const hasNote = !!(loan.note && String(loan.note).trim());
                    return `
                    <tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                        <td class="py-2 px-1.5 font-semibold text-slate-900 dark:text-white"><div class="flex items-center gap-1">
                            ${loanMergeMode ? `<input type="checkbox" class="loan-sel w-3.5 h-3.5 rounded cursor-pointer shrink-0" value="${esc(loan.id)}" data-on-change="updateMergeBar()" title="Selecionar para unificar">` : ''}
                            <input type="text" value="${esc(loan.name)}" data-on-change="updateLoanField(${idx}, 'name', this.value)" class="w-[70px] bg-transparent font-semibold text-xs focus:outline-none focus:underline"></div>
                        </td>
                        <td class="py-2 px-1">
                            <input type="date" value="${esc(loan.date || '')}" data-on-change="updateLoanField(${idx}, 'date', this.value)" class="w-[98px] bg-transparent text-xs text-slate-500 dark:text-slate-400 focus:outline-none">
                        </td>
                        <td class="py-2 px-1 text-right">
                            <input type="text" inputmode="decimal" autocomplete="off" data-money data-money-ref="loans" value="${fmtIn(loan.principal)}" data-on-change="updateLoanField(${idx}, 'principal', this.value)" class="w-[68px] text-right tabular-nums text-xs bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 px-1 py-0.5 rounded focus:outline-none">
                        </td>
                        <td class="py-2 px-1 text-right whitespace-nowrap">
                            <div class="inline-flex items-center justify-end">
                                <input type="text" inputmode="decimal" autocomplete="off" data-pct value="${fmtPct(loan.interestRate)}" data-on-change="updateLoanField(${idx}, 'interestRate', this.value)" class="w-9 text-right tabular-nums text-xs bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 px-0.5 py-0.5 rounded focus:outline-none"><span class="text-slate-400">%</span>
                            </div>
                        </td>
                        <td class="py-2 px-1 text-right tabular-nums text-xs text-slate-500 whitespace-nowrap">${formatBRL(loan.interestAmount)}</td>
                        <td class="py-2 px-1 text-right">
                            <input type="text" inputmode="decimal" autocomplete="off" data-money="signed" value="${fmtIn(loan.exceptional)}" data-on-change="updateLoanField(${idx}, 'exceptional', this.value)" class="w-[54px] text-right tabular-nums text-xs bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 px-1 py-0.5 rounded focus:outline-none">
                        </td>
                        <td class="py-2 px-1 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">${formatBRL(loan.totalDue)}</td>
                        <td class="py-2 px-1 text-right tabular-nums font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap">${formatBRL(shownPaid)}</td>
                        <td class="py-2 px-1 text-right tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">${formatBRL(shownRemaining)}</td>
                        <td class="py-2 px-1">
                            <input type="date" value="${esc(loan.dueDate || '')}" data-on-change="updateLoanField(${idx}, 'dueDate', this.value)" class="w-[98px] bg-transparent text-xs text-slate-500 dark:text-slate-400 focus:outline-none">
                        </td>
                        <td class="py-2 px-1 text-center">
                            <span class="inline-block text-xs font-medium whitespace-nowrap ${loan.badgeClass}">${loan.status}</span>
                        </td>
                        <td class="py-2 px-1.5 text-right whitespace-nowrap">
                            <div class="inline-flex items-center gap-0.5">
                                ${loan.remaining > 0.005 && !loan.isFuture ? `
                                    <button data-id="${esc(loan.id)}" data-on-click="openPaymentModal(this.dataset.id)" class="px-1.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition" title="Registrar recebimento">+ Receber</button>
                                    <button data-id="${esc(loan.id)}" data-on-click="openRenewModal(this.dataset.id)" class="p-1 text-slate-400 hover:text-amber-500 transition" title="Renovar / rolar prazo"><i class="ph-bold ph-arrows-clockwise text-sm"></i></button>
                                ` : ''}
                                <button data-id="${esc(loan.id)}" data-on-click="openNoteModal(this.dataset.id)" class="p-1 ${hasNote ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 hover:text-indigo-500'} transition" title="${hasNote ? 'Nota: ' + esc(loan.note) : 'Adicionar observação'}"><i class="ph-bold ph-note-pencil text-sm"></i></button>
                                <button data-id="${esc(loan.id)}" data-on-click="copyLoanSummary(this.dataset.id)" class="p-1 text-slate-400 hover:text-emerald-500 transition" title="Copiar resumo para cobrança"><i class="ph-bold ph-copy text-sm"></i></button>
                                <button data-on-click="deleteLoan(${idx})" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Excluir"><i class="ph-bold ph-trash text-sm"></i></button>
                            </div>
                        </td>
                    </tr>
                `; }).join('');
            }

            const paymentsBox = document.getElementById('loan-payments-history');
            if (!appState.loanPayments || appState.loanPayments.length === 0) {
                paymentsBox.innerHTML = `<div class="text-slate-400 italic py-2">Nenhum pagamento de empréstimo registrado ainda.</div>`;
            } else {
                paymentsBox.innerHTML = appState.loanPayments.map(p => `
                    <div class="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                        <div>
                            <span class="font-semibold text-slate-800 dark:text-slate-200">${esc(p.loanName)}</span>
                            <span class="text-slate-400 ml-2">em ${formatDateBR(p.date)}</span>
                            ${p.date > m.refDate ? '<span class="ml-2 text-xs text-slate-500 dark:text-slate-400">Após Data Ref.</span>' : ''}
                        </div>
                        <div class="flex items-center gap-3">
                            <span class="tabular-nums font-medium text-emerald-600 dark:text-emerald-400">+${formatBRL(p.amount)}</span>
                            <button data-id="${esc(p.id)}" data-on-click="deleteLoanPayment(this.dataset.id)" class="text-slate-400 hover:text-rose-500 transition" title="Remover pagamento"><i class="ph-bold ph-trash"></i></button>
                        </div>
                    </div>
                `).join('');
            }
        }

        // =========================================================================
        // 5. CONCILIAÇÃO E CONTROLE
        // =========================================================================
        function previewReconciliationDiff() {
            const inputVal = document.getElementById('bank-actual-input').value;
            const previewEl = document.getElementById('reconcile-diff-preview');
            if (!previewEl) return;
            if (inputVal === '' || isNaN(num(inputVal))) {
                previewEl.textContent = 'Diferença: R$ 0,00';
                previewEl.className = 'text-xs font-bold text-slate-500';
                return;
            }
            const m = calculateFinancialMetrics();
            const diff = Money.sub(round2(num(inputVal)), m.cashToday);
            previewEl.textContent = `Diferença: ${diff >= 0 ? '+' : ''}${formatBRL(diff)}${Math.abs(diff) > Math.max(100, Math.abs(m.cashToday) * 0.05) ? ' ⚠ grande, confira' : ''}`;
            previewEl.className = `text-xs font-bold ${diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : diff < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'}`;
        }

        function applyBankReconciliation(skipConfirm = false) {
            const inputEl = document.getElementById('bank-actual-input');
            const rawVal = num(inputEl.value);
            if (inputEl.value.trim() === '' || isNaN(rawVal)) { showToast('Digite o novo valor do Caixa Líquido Hoje.', 'error'); return; }

            const m = calculateFinancialMetrics();
            const newCash = round2(rawVal);
            const prevCash = m.cashToday;
            const diff = Money.sub(newCash, prevCash);

            if (Math.abs(diff) < 0.01) { showToast('O caixa já está exatamente nesse valor.', 'info'); return; }

            if (!skipConfirm) {
                const warns = [];
                if (m.refDate !== getTodayISO()) warns.push(`A Data Ref. (${formatDateBR(m.refDate)}) não é hoje: o ajuste vale para o caixa nessa data.`);
                if (Math.abs(diff) > Math.max(100, Math.abs(prevCash) * 0.05)) warns.push(`O ajuste de ${diff >= 0 ? '+' : ''}${formatBRL(diff)} é grande (caixa vai de ${formatBRL(prevCash)} para ${formatBRL(newCash)}).`);
                if (warns.length) {
                    openConfirmModal('Confirmar ajuste do caixa', warns.join(' ') + ' Aplicar mesmo assim?', () => applyBankReconciliation(true));
                    return;
                }
            }
            pushUndoSnapshot();
            // O ajuste (positivo ou negativo) entra no campo Adicional do mês da Data Ref.
            const targetMonth = appState.months.find(item => item.id === m.refMonthId) || appState.months[appState.months.length - 1];
            targetMonth.adicional = Money.add(targetMonth.adicional, diff);
            logChange(`Ajuste do caixa: ${formatBRL(prevCash)} → ${formatBRL(newCash)} (${diff >= 0 ? '+' : ''}${formatBRL(diff)}) em ${targetMonth.label}`);

            appState.yieldHistory.unshift({
                id: 'conc-' + Date.now(), date: appState.referenceDate, timestamp: formatDateTimeNowBR(),
                monthId: targetMonth.id, monthLabel: targetMonth.label, entryType: 'aporte_ajuste', prevBalance: prevCash, newBalance: newCash, diff
            });

            inputEl.value = ''; inputEl.dataset.prev = '';
            saveState();
            renderAll();
            showToast(`Caixa ajustado de ${formatBRL(prevCash)} para ${formatBRL(newCash)} (${diff >= 0 ? '+' : ''}${formatBRL(diff)}).`);
        }

        function handleReferenceDateChange(newDate) {
            if (!newDate) return;
            pushUndoSnapshot();
            appState.referenceDate = newDate;
            // Data diferente de hoje = modo manual (simulação); igual a hoje = volta ao automático
            appState.autoReferenceDate = (newDate === getTodayISO());
            logChange(`Data de referência: ${formatDateBR(newDate)} (${appState.autoReferenceDate ? 'automática' : 'manual'})`);
            saveState();
            renderAll();
            showToast(`Data de referência: ${formatDateBR(newDate)} (${appState.autoReferenceDate ? 'automática' : 'manual'}).`, 'info');
        }

        function setReferenceToday() {
            pushUndoSnapshot();
            appState.autoReferenceDate = true;
            appState.referenceDate = getTodayISO();
            saveState();
            renderAll();
            showToast('Data de referência voltou a acompanhar o dia atual.', 'info');
        }

        // Em modo automático, a Data Ref. acompanha o calendário (virada do dia, aba reaberta etc.)
        function syncReferenceDate() {
            if (appState.autoReferenceDate && appState.referenceDate !== getTodayISO()) {
                appState.referenceDate = getTodayISO();
                saveState({ trackChange: false });
                renderAll();
            }
        }

        function updateMonthField(index, field, val) {
            pushUndoSnapshot();
            let nv = round2(num(val) || 0);
            if (field === 'despesas' || field === 'retiradas') nv = -Math.abs(nv);
            const ds = datedSum(appState.months[index].id, field);
            const old = Money.add((appState.months[index][field] || 0), ds);
            if (old !== nv) logChange(`${appState.months[index].label} · ${field}: ${formatBRL(old)} → ${formatBRL(nv)}`);
            appState.months[index][field] = Money.sub(nv, ds);
            saveState();
            renderAll();
        }

        function deleteMonthRow(index) {
            if (appState.months.length <= 1) { showToast('É necessário manter pelo menos 1 mês na tabela.', 'error'); return; }
            const label = appState.months[index].label;
            const monthIdDel = appState.months[index].id;
            const nDated = (appState.entries || []).filter(e => (e.date || '').startsWith(monthIdDel)).length;
            openConfirmModal('Excluir Mês', `Deseja remover ${label} do controle mensal?${nDated ? ` Os ${nDated} lançamentos com data desse mês também serão excluídos.` : ''}`, () => {
                pushUndoSnapshot();
                appState.entries = (appState.entries || []).filter(e => !(e.date || '').startsWith(monthIdDel));
                logChange(`Mês removido: ${label}${nDated ? ' (' + nDated + ' lançamentos datados)' : ''}`);
                appState.months.splice(index, 1);
                saveState();
                renderAll();
                showToast(`Mês ${label} removido.`);
            });
        }

        // =========================================================================
        // 6. EMPRÉSTIMOS E EVENTOS FUTUROS
        // =========================================================================
        // Lê um valor em R$ (aceita 1.234,56 · 1,234.56 · 1234.56 · contas e atalhos); devolve sempre o valor absoluto
        function parseCurrencyBR(str) {
            const v = MoneyInput.parse(str);
            return v === null ? 0 : Math.abs(round2(v));
        }

        function addNewLoan(e) {
            e.preventDefault();
            const name = document.getElementById('loan-name').value.trim().toUpperCase();
            const date = document.getElementById('loan-date').value;
            const principal = parseCurrencyBR(document.getElementById('loan-principal').value);
            const interestRate = parsePct(document.getElementById('loan-interest-rate').value);
            const dueDate = document.getElementById('loan-due-date').value;
            const note = (document.getElementById('loan-note')?.value || '').trim();

            if (!name) return;
            if (principal < 0 || interestRate < 0) { showToast('Valor e juros não podem ser negativos.', 'error'); return; }
            if (date && dueDate && dueDate < date) { showToast('O vencimento não pode ser anterior à data do empréstimo.', 'error'); return; }

            pushUndoSnapshot();
            appState.loans.push({ id: 'loan-' + Date.now(), name, date, principal, interestRate, exceptional: 0, paid: 0, dueDate, note });
            logChange(`Empréstimo criado: ${name} — ${formatBRL(principal)} a ${interestRate}%${dueDate ? ', vence ' + formatDateBR(dueDate) : ''}`);

            e.target.reset();
            document.getElementById('loan-interest-rate').value = '';
            saveState();
            renderAll();
            const future = date && date > (appState.referenceDate || getTodayISO());
            showToast(future ? `Empréstimo de ${name} agendado: só sai do caixa em ${formatDateBR(date)}.` : `Empréstimo para ${name} registrado!`);
        }

        function updateLoanField(index, field, value) {
            const loan = appState.loans[index];
            const numeric = ['principal', 'interestRate', 'exceptional'].includes(field);
            const next = numeric ? (field === 'interestRate' ? (parseFloat(String(value ?? '').replace(',', '.')) || 0) : round2(num(value) || 0)) : value;

            if (numeric) {
                if ((field === 'principal' || field === 'interestRate') && next < 0) {
                    showToast('Valor não pode ser negativo.', 'error'); renderAll(); return;
                }
                // Não permite reduzir o total devido abaixo do que já foi recebido
                const t = { ...loan, [field]: next };
                const due = round2(t.principal + t.principal * (t.interestRate / 100) + (t.exceptional || 0));
                if (round2(loan.paid || 0) > due + 0.005) {
                    showToast(`Total devido (${formatBRL(due)}) ficaria menor que o já recebido (${formatBRL(loan.paid)}). Remova pagamentos antes.`, 'error');
                    renderAll(); return;
                }
            }
            if (field === 'date' && next) {
                if (loan.dueDate && loan.dueDate < next) {
                    showToast('A data do empréstimo não pode ser posterior ao vencimento.', 'error'); renderAll(); return;
                }
                const early = (appState.loanPayments || []).some(p => p.loanId === loan.id && p.date < next);
                if (early) { showToast('Há pagamentos anteriores a essa data. Ajuste ou remova-os primeiro.', 'error'); renderAll(); return; }
            }
            if (field === 'dueDate' && next && loan.date && next < loan.date) {
                showToast('O vencimento não pode ser anterior à data do empréstimo.', 'error'); renderAll(); return;
            }

            pushUndoSnapshot();
            if (loan[field] !== next) {
                const fm = v => numeric ? (field === 'interestRate' ? v + '%' : formatBRL(v)) : (v || '—');
                logChange(`Empréstimo ${loan.name} · ${field}: ${fm(loan[field])} → ${fm(next)}`);
            }
            loan[field] = next;
            saveState();
            renderAll();
        }

        function deleteLoan(index) {
            const loan = appState.loans[index];
            openConfirmModal('Excluir Empréstimo', `Deseja excluir o registro de ${loan.name} e seus pagamentos?`, () => {
                pushUndoSnapshot();
                appState.loanPayments = (appState.loanPayments || []).filter(p => p.loanId !== loan.id);
                logChange(`Empréstimo excluído: ${loan.name} (${formatBRL(loan.principal)}, ${formatDateBR(loan.date)})`);
                appState.loans.splice(index, 1);
                saveState();
                renderAll();
                showToast(`Registro de ${loan.name} excluído.`);
            });
        }

        function openPaymentModal(loanId) {
            const m = calculateFinancialMetrics();
            const loan = m.computedLoans.find(l => l.id === loanId);
            if (!loan) return;
            if (loan.isFuture) { showToast('Este empréstimo ainda não ocorreu na data de referência.', 'error'); return; }

            document.getElementById('payment-loan-id').value = loan.id;
            document.getElementById('payment-modal-subtitle').textContent = `Devedor: ${loan.name}`;
            document.getElementById('payment-modal-total').textContent = formatBRL(loan.totalDue);
            document.getElementById('payment-modal-paid').textContent = formatBRL(loan.paid);
            document.getElementById('payment-modal-remaining').textContent = formatBRL(loan.remaining);
            const amountEl = document.getElementById('payment-amount');
            amountEl.value = fmtIn(loan.remaining);
            amountEl.max = loan.remaining.toFixed(2);
            amountEl.dataset.remaining = fmtIn(loan.remaining);
            const dateEl = document.getElementById('payment-date');
            dateEl.value = m.refDate;
            dateEl.min = loan.date || '';

            const modal = document.getElementById('payment-modal');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }

        function closePaymentModal() {
            const modal = document.getElementById('payment-modal');
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }

        function fillFullLoanRemaining() {
            const input = document.getElementById('payment-amount');
            input.value = input.dataset.remaining || '';
        }

        function submitLoanPayment(e) {
            e.preventDefault();
            const loanId = document.getElementById('payment-loan-id').value;
            const amount = round2(num(document.getElementById('payment-amount').value) || 0);
            const date = document.getElementById('payment-date').value || appState.referenceDate || getTodayISO();
            const loan = appState.loans.find(l => l.id === loanId);
            if (!loan || amount <= 0) return;

            const cl = calculateFinancialMetrics().computedLoans.find(l => l.id === loanId);
            if (amount > cl.remaining + 0.005) {
                showToast(`Valor acima do saldo devedor (${formatBRL(cl.remaining)}). Não é possível receber mais do que o devido.`, 'error');
                return;
            }
            if (loan.date && date < loan.date) {
                showToast(`A data do recebimento não pode ser anterior ao empréstimo (${formatDateBR(loan.date)}).`, 'error');
                return;
            }

            pushUndoSnapshot();
            appState.loanPayments = appState.loanPayments || [];
            appState.loanPayments.unshift({ id: 'pay-' + Date.now(), loanId: loan.id, loanName: loan.name, date, amount });
            loan.paid = round2(appState.loanPayments.filter(p => p.loanId === loan.id).reduce((a, p) => a + round2(p.amount), 0));

            logChange(`Recebimento de ${formatBRL(amount)} (${loan.name}) em ${formatDateBR(date)}`);
            closePaymentModal();
            saveState();
            renderAll();
            showToast(`Recebimento de ${formatBRL(amount)} (${loan.name}) registrado em ${formatDateBR(date)}!`);
        }

        function deleteLoanPayment(paymentId) {
            openConfirmModal('Remover Pagamento', 'Deseja excluir este pagamento do histórico?', () => {
                pushUndoSnapshot();
                const target = (appState.loanPayments || []).find(p => p.id === paymentId);
                appState.loanPayments = (appState.loanPayments || []).filter(p => p.id !== paymentId);
                if (target) {
                    logChange(`Recebimento removido: ${target.loanName} — ${formatBRL(target.amount)} de ${formatDateBR(target.date)}`);
                    const loan = appState.loans.find(l => l.id === target.loanId);
                    if (loan) loan.paid = round2(appState.loanPayments.filter(p => p.loanId === loan.id).reduce((a, p) => a + round2(p.amount), 0));
                }
                saveState();
                renderAll();
                showToast('Pagamento removido.', 'info');
            });
        }

        function toggleFutureEvent(id) {
            pushUndoSnapshot();
            const evt = appState.futureEvents.find(e => e.id === id);
            if (evt) { evt.active = !evt.active;
                logChange(`Evento futuro ${evt.active ? 'ativado' : 'desativado'}: ${evt.name}`); saveState(); renderAll(); }
        }

        function addFutureEvent(e) {
            e.preventDefault();
            const name = document.getElementById('new-event-name').value.trim();
            const amount = round2(num(document.getElementById('new-event-amount').value) || 0);
            if (!name || amount === 0) return;
            pushUndoSnapshot();
            appState.futureEvents.push({ id: 'evt-' + Date.now(), name, amount, active: true });
            logChange(`Evento futuro criado: ${name} (${formatBRL(amount)})`);
            e.target.reset();
            saveState();
            renderAll();
            showToast(`Evento futuro "${name}" incluído!`);
        }

        function deleteFutureEvent(id) {
            pushUndoSnapshot();
            const delEvt = appState.futureEvents.find(e => e.id === id);
            if (delEvt) logChange(`Evento futuro excluído: ${delEvt.name} (${formatBRL(delEvt.amount)})`);
            appState.futureEvents = appState.futureEvents.filter(e => e.id !== id);
            saveState();
            renderAll();
        }

        // =========================================================================
        // 7. GRÁFICOS
        // =========================================================================
        function chartTokens() {
            // Cores dos gráficos (canvas) vêm das variáveis CSS do tema, lidas a cada desenho
            const cs = getComputedStyle(document.documentElement);
            const light = !document.documentElement.classList.contains('dark');
            const sh = light ? 600 : 400;
            const rgb = (name, a) => { const v = cs.getPropertyValue(name).trim().split(/\s+/).join(', '); return a == null ? 'rgb(' + v + ')' : 'rgba(' + v + ', ' + a + ')'; };
            return {
                text: rgb(light ? '--s-700' : '--s-300'), grid: rgb('--s-500', light ? 0.2 : 0.18),
                accent: rgb('--ac-' + sh), income: rgb('--in-' + sh), expense: rgb('--ex-' + sh), warn: rgb('--wa-' + sh), info: '#1696b3',
                incomeA: rgb('--in-' + sh, 0.75), expenseA: rgb('--ex-' + sh, 0.75)
            };
        }

        function renderCharts(m) {
            const tk = chartTokens();
            const textColor = tk.text;
            const gridColor = tk.grid;

            const ctx1 = document.getElementById('chart-monthly-evolution').getContext('2d');
            if (charts.evolution) charts.evolution.destroy();
            charts.evolution = new Chart(ctx1, {
                type: 'bar',
                data: {
                    labels: m.computedMonths.map(x => x.label),
                    datasets: [
                        { type: 'line', label: 'Saldo Acumulado', data: m.computedMonths.map(x => x.accumulated), borderColor: tk.info, backgroundColor: tk.info, borderWidth: 3, tension: 0.3, yAxisID: 'y' },
                        { label: 'Entradas', data: m.computedMonths.map(x => x.totalIn), backgroundColor: tk.incomeA, borderRadius: 6 },
                        { label: 'Despesas + Retiradas', data: m.computedMonths.map(x => x.totalOut), backgroundColor: tk.expenseA, borderRadius: 6 }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { labels: { color: textColor, font: { size: 11 } } },
                        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` } }
                    },
                    scales: {
                        x: { ticks: { color: textColor, font: { size: 10 } }, grid: { display: false } },
                        y: { ticks: { color: textColor, font: { size: 10 }, callback: (v) => formatBRL(v) }, grid: { color: gridColor } }
                    }
                }
            });

            const ctx2 = document.getElementById('chart-composition').getContext('2d');
            if (charts.composition) charts.composition.destroy();
            charts.composition = new Chart(ctx2, {
                type: 'doughnut',
                data: {
                    labels: ['Caixa Líquido Hoje', 'Empréstimos a Receber', 'Projeções Extras Ativas'],
                    datasets: [{
                        data: [Math.max(0, m.cashToday), Math.max(0, m.receivableToday), Math.max(0, m.activeFutureEventsTotal)],
                        backgroundColor: [tk.info, tk.warn, tk.accent],
                        borderWidth: 0
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false, cutout: '65%',
                    plugins: {
                        legend: { position: 'bottom', labels: { color: textColor, padding: 16 } },
                        tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${formatBRL(ctx.parsed)}` } }
                    }
                }
            });

            chartEmpty('chart-composition', !(m.cashToday > 0 || m.receivableToday > 0 || m.activeFutureEventsTotal > 0), 'Ainda não há valores positivos para mostrar.');

            const ctx3 = document.getElementById('chart-loans').getContext('2d');
            if (charts.loans) charts.loans.destroy();
            const activeLoans = m.computedLoans.filter(l => l.totalDue > 0);
            chartEmpty('chart-loans', !activeLoans.length, 'Ainda não há empréstimos.');
            charts.loans = new Chart(ctx3, {
                type: 'bar',
                data: {
                    labels: activeLoans.map(l => l.name),
                    datasets: [
                        { label: 'Já Recebido (R$)', data: activeLoans.map(l => l.paid), backgroundColor: tk.income, borderRadius: 6 },
                        { label: 'Saldo Pendente (R$)', data: activeLoans.map(l => l.remaining), backgroundColor: tk.warn, borderRadius: 6 }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { labels: { color: textColor } },
                        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` } }
                    },
                    scales: {
                        x: { stacked: true, ticks: { color: textColor }, grid: { display: false } },
                        y: { stacked: true, ticks: { color: textColor, callback: (v) => formatBRL(v) }, grid: { color: gridColor } }
                    }
                }
            });
        }

        // =========================================================================
        // 8. NAVEGAÇÃO, TEMA E EXPORTAÇÃO COMPLETA
        // =========================================================================
        // ===== Navegação (menu lateral + barra inferior) =====
        const NAV_STATE = {
            side: {
                on: 'text-white font-semibold',
                off: 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 font-medium'
            },
            bottom: {
                on: 'bn-on',
                off: 'bn-off'
            }
        };
        const SIDEBAR_KEY = 'financas_pro_sidebar';

        function setActiveNav(tabName) {
            document.querySelectorAll('.nav-item').forEach(btn => {
                const st = NAV_STATE[btn.dataset.nav];
                if (!st) return;
                const active = btn.dataset.tab === tabName;
                btn.classList.remove(...(active ? st.off : st.on).split(' '));
                btn.classList.add(...(active ? st.on : st.off).split(' '));
                if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
            });
        }

        function toggleSidebar() {
            const body = document.body;
            const willCollapse = !body.classList.contains('sb-collapsed');
            const sbEl = document.getElementById('app-sidebar');
            const oldW = sbEl ? sbEl.getBoundingClientRect().width : 0;
            if (!willCollapse) {
                // ao expandir, os nomes aparecem só depois que o menu abriu (evita texto vazando)
                body.classList.add('sb-expanding');
                setTimeout(() => body.classList.remove('sb-expanding'), 280);
            }
            body.classList.toggle('sb-collapsed', willCollapse);
            const btn = document.getElementById('sidebar-toggle');
            if (btn) {
                btn.setAttribute('aria-expanded', String(!willCollapse));
                btn.setAttribute('aria-label', willCollapse ? 'Expandir menu' : 'Recolher menu');
                btn.dataset.label = willCollapse ? 'Expandir menu' : 'Recolher menu';
            }
            storageSet(SIDEBAR_KEY, willCollapse ? '1' : '0');
            // Deslize do conteúdo: o layout final é aplicado na hora e o conteúdo "volta" da posição antiga até a nova
            // com transform (GPU), na mesma duração/curva da largura do menu.
            const newW = parseFloat(getComputedStyle(body).paddingLeft) || 0;
            const delta = oldW - newW;
            const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            (window.__sbAnims || []).forEach(a => a.cancel());
            window.__sbAnims = [];
            if (sbEl && oldW > 0 && Math.abs(delta) > 1 && !reduce) {
                const root = document.documentElement;
                root.classList.add('sb-sliding');
                document.querySelectorAll('header.sticky, main').forEach(el => {
                    if (!el.animate) return;
                    const a = el.animate(
                        [{ transform: `translateX(${delta}px)` }, { transform: 'translateX(0)' }],
                        { duration: 300, easing: 'cubic-bezier(.4, 0, .2, 1)' }
                    );
                    window.__sbAnims.push(a);
                });
                clearTimeout(window.__sbSlideT);
                window.__sbSlideT = setTimeout(() => root.classList.remove('sb-sliding'), 320);
            }
            // o conteúdo muda de largura na hora: gráficos recalculam no próximo quadro
            requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        }

        // ===== Cabeçalho: menu "⋯" (celular) =====
        function closeHeaderMenu() {
            const panel = document.getElementById('hdr-secondary');
            const btn = document.getElementById('hdr-more-btn');
            if (panel) panel.classList.remove('open');
            if (btn) btn.setAttribute('aria-expanded', 'false');
        }
        function toggleHeaderMenu(ev) {
            if (ev) ev.stopPropagation();
            const panel = document.getElementById('hdr-secondary');
            const btn = document.getElementById('hdr-more-btn');
            if (!panel) return;
            const open = panel.classList.toggle('open');
            if (btn) btn.setAttribute('aria-expanded', String(open));
        }
        document.addEventListener('click', (e) => {
            const panel = document.getElementById('hdr-secondary');
            if (!panel || !panel.classList.contains('open')) return;
            const insideAction = e.target.closest('#hdr-secondary .hdr-act') && !e.target.closest('#theme-toggle, #theme-menu');
            if (insideAction || !e.target.closest('#hdr-secondary, #hdr-more-btn')) closeHeaderMenu();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHeaderMenu(); });

        (function initSidebarAria() {
            const btn = document.getElementById('sidebar-toggle');
            if (btn && document.body.classList.contains('sb-collapsed')) {
                btn.setAttribute('aria-expanded', 'false');
                btn.setAttribute('aria-label', 'Expandir menu');
                btn.dataset.label = 'Expandir menu';
            }
        })();

        function switchTab(tabName) {
            if (tabName !== 'emprestimos' && loanMergeMode) {
                loanMergeMode = false;
                renderAll();
            }
            // Empréstimos sempre abre em "Em aberto"
            if (tabName === 'emprestimos' && loanFilter !== 'open') { loanFilter = 'open'; dirtyTabs.add('emprestimos'); }
            document.querySelectorAll('.tab-view').forEach(el => el.classList.add('hidden'));
            document.getElementById(`view-${tabName}`).classList.remove('hidden');
            setActiveNav(tabName);
            window.scrollTo(0, 0);
            storageSet(TAB_KEY, tabName);
            // Abas que ficaram para trás são desenhadas agora; cartões e gráficos sempre atualizam ao abrir
            if (tabName === 'cartoes' && typeof renderCardsTab === 'function') { renderCardsTab(); dirtyTabs.delete('cartoes'); }
            else if (tabName === 'graficos') { renderCharts(calculateFinancialMetrics()); dirtyTabs.delete('graficos'); }
            else if (dirtyTabs.has(tabName)) renderTab(tabName);
        }

        function exportXLSX() {
            if (typeof XLSX === 'undefined') { showToast('Biblioteca XLSX não carregada. Use a exportação CSV ou JSON.', 'error'); return; }
            try {
                const m = calculateFinancialMetrics();
                const wb = XLSX.utils.book_new();
                const add = (rows, name) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);

                add([
                    ['Indicador', 'Valor (R$)'],
                    ['Data de Referencia', appState.referenceDate],
                    ['Meta de Reserva', appState.reserveGoal || 0],
                    ['Saldo Inicial Base', appState.initialBalance],
                    ['Acumulado Reserva ate Data Ref.', m.accUpToRef],
                    ['Capital Emprestado (ate Data Ref.)', m.principalOutToday],
                    ['Recebido de Emprestimos (ate Data Ref.)', m.paidToday],
                    ['Caixa Liquido Hoje', m.cashToday],
                    ['Saldo a Receber (Emprestimos)', m.receivableToday],
                    ['Patrimonio Atual Real', m.netWorthToday],
                    ['Lancamentos Futuros na Tabela Mensal', m.futureMonthsNet],
                    ['Juros de Emprestimos Futuros', m.futureLoansGain],
                    ['Projecoes Extras Ativas', m.activeFutureEventsTotal],
                    ['Projecao Futura Total', m.projectedTotal]
                ], 'PAINEL');

                const controle = [['Mes/Ano', '1a Parc', '2a Parc', 'Adicional', 'Despesas', 'Cartao', 'Retiradas', 'Saldo Mes', 'Acumulado']];
                m.computedMonths.forEach(r => controle.push([r.label, r.parc1, r.parc2, r.adicional, r.despesas, r.cartao, r.retiradas, r.monthBalance, r.accumulated]));
                add(controle, 'CONTROLE');

                const cardsSheet = [['Fatura (Mes)', 'Cartao', 'Data', 'Descricao', 'Categoria', 'Valor']];
                (appState.cardTransactions || []).forEach(t => {
                    const mo = appState.months.find(x => x.id === t.monthId);
                    cardsSheet.push([mo ? mo.label : t.monthId, t.card, t.date || '', t.description, t.category, t.amount]);
                });
                add(cardsSheet, 'CARTOES_GASTOS');

                const loans = [['Devedor', 'Data', 'Emprestado', 'Juros %', 'Juros R$', 'Excepcional', 'Total Devido', 'Recebido', 'Saldo', 'Vencimento', 'Situacao', 'Observacao']];
                m.computedLoans.forEach(l => loans.push([l.name, l.date, l.principal, l.interestRate, l.interestAmount, l.exceptional, l.totalDue, l.paid, l.remaining, l.dueDate, l.status, l.note || '']));
                add(loans, 'EMPRESTIMOS');

                const pays = [['Devedor', 'Data do Recebimento', 'Valor Recebido', 'ID Emprestimo']];
                (appState.loanPayments || []).forEach(p => pays.push([p.loanName, p.date, p.amount, p.loanId]));
                add(pays, 'PAGAMENTOS');

                const evts = [['Evento', 'Valor', 'Ativo']];
                (appState.futureEvents || []).forEach(ev => evts.push([ev.name, ev.amount, ev.active ? 'Sim' : 'Nao']));
                add(evts, 'EVENTOS_FUTUROS');

                const hist = [['Registro', 'Data Ref', 'Mes', 'Tipo', 'Saldo Anterior', 'Saldo Novo', 'Diferenca']];
                (appState.yieldHistory || []).forEach(h => hist.push([h.timestamp || '', h.date || '', h.monthLabel || '', h.entryType || 'rendimento', h.prevBalance || 0, h.newBalance || 0, h.diff || 0]));
                add(hist, 'HISTORICO_CAIXA');

                const movD = [['Data', 'Tipo', 'Valor', 'Observacao']];
                (appState.entries || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1)).forEach(en => movD.push([en.date, DATED_LABELS[en.field] || en.field, en.amount, en.note || '']));
                add(movD, 'LANCAMENTOS_DATADOS');
                const audit = [['Data/Hora', 'Descricao']];
                (appState.auditLog || []).forEach(h => audit.push([h.ts, h.text]));
                add(audit, 'HISTORICO_ALTERACOES');

                XLSX.writeFile(wb, `controle_financeiro_${appState.referenceDate}.xlsx`);
                markBackupDone();
                showToast('Planilha Excel (.xlsx) exportada com sucesso!');
            } catch (err) {
                console.error(err);
                showToast('Erro ao gerar arquivo .xlsx.', 'error');
            }
        }

        function downloadBlob(content, type, filename) {
            const blob = new Blob([content], { type });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
        }

        function exportJSON() {
            downloadBlob(JSON.stringify(appState, null, 2), 'application/json', `backup_financas_pro_${appState.referenceDate}.json`);
            markBackupDone();
            showToast('Backup JSON integral exportado com sucesso!');
        }

        function importJSON(event) {
            const file = event.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = function (e) {
                try {
                    const imported = safeParseJSON(e.target.result);
                    if (!Array.isArray(imported.months) || imported.months.length === 0 || !Array.isArray(imported.loans)) throw new Error('Formato inválido');
                    createAutoSnapshot(true);
                    pushUndoSnapshot();
                    appState = normalizeState({ ...createZeroData(), ...imported });
                    window.appState = appState;
                    logChange('Backup JSON importado');
                    saveState();
                    renderAll();
                    showToast('Backup importado com sucesso!');
                } catch (err) {
                    showToast('Arquivo JSON inválido ou corrompido.', 'error');
                }
            };
            reader.readAsText(file);
            event.target.value = '';
        }

        function exportCSV() {
            const m = calculateFinancialMetrics();
            const c = v => String(v ?? '').replace(/;/g, ',').replace(/[\r\n]+/g, ' ');
            const n = v => (Number(v) || 0).toFixed(2);
            let csv = '\uFEFF';

            csv += 'RESUMO\nIndicador;Valor\n';
            csv += `Data de Referencia;${c(appState.referenceDate)}\nMeta de Reserva;${n(appState.reserveGoal || 0)}\nCaixa Liquido Hoje;${n(m.cashToday)}\nSaldo a Receber;${n(m.receivableToday)}\nPatrimonio Atual;${n(m.netWorthToday)}\nJuros de Emprestimos Futuros;${n(m.futureLoansGain)}\nProjecoes Extras Ativas;${n(m.activeFutureEventsTotal)}\nProjecao Futura Total;${n(m.projectedTotal)}\n`;

            csv += '\nCONTROLE MENSAL\nMes/Ano;1a Parc;2a Parc;Adicional;Despesas;Cartao;Retiradas;Saldo Mes;Acumulado\n';
            m.computedMonths.forEach(r => {
                csv += `${c(r.label)};${n(r.parc1)};${n(r.parc2)};${n(r.adicional)};${n(r.despesas)};${n(r.cartao)};${n(r.retiradas)};${n(r.monthBalance)};${n(r.accumulated)}\n`;
            });

            csv += '\nCARTOES E GASTOS\nFatura;Cartao;Data;Descricao;Categoria;Valor\n';
            (appState.cardTransactions || []).forEach(t => {
                const mo = appState.months.find(x => x.id === t.monthId);
                csv += `${c(mo ? mo.label : t.monthId)};${c(t.card)};${c(t.date)};${c(t.description)};${c(t.category)};${n(t.amount)}\n`;
            });

            csv += '\nEMPRESTIMOS\nDevedor;Data;Emprestado;Juros %;Juros R$;Excepcional;Total Devido;Recebido;Saldo;Vencimento;Situacao;Observacao\n';
            m.computedLoans.forEach(l => {
                csv += `${c(l.name)};${c(l.date)};${n(l.principal)};${l.interestRate};${n(l.interestAmount)};${n(l.exceptional)};${n(l.totalDue)};${n(l.paid)};${n(l.remaining)};${c(l.dueDate)};${l.status};${c(l.note)}\n`;
            });

            csv += '\nPAGAMENTOS RECEBIDOS\nDevedor;Data;Valor\n';
            (appState.loanPayments || []).forEach(p => { csv += `${c(p.loanName)};${c(p.date)};${n(p.amount)}\n`; });

            csv += '\nEVENTOS FUTUROS\nEvento;Valor;Ativo\n';
            (appState.futureEvents || []).forEach(ev => { csv += `${c(ev.name)};${n(ev.amount)};${ev.active ? 'Sim' : 'Nao'}\n`; });

            csv += '\nHISTORICO DE CAIXA\nRegistro;Data Ref;Mes;Tipo;Saldo Anterior;Saldo Novo;Diferenca\n';
            (appState.yieldHistory || []).forEach(h => {
                csv += `${c(h.timestamp)};${c(h.date)};${c(h.monthLabel)};${c(h.entryType)};${n(h.prevBalance)};${n(h.newBalance)};${n(h.diff)}\n`;
            });

            csv += '\nLANCAMENTOS DATADOS\nData;Tipo;Valor;Observacao\n';
            (appState.entries || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1)).forEach(en => { csv += `${c(en.date)};${c(DATED_LABELS[en.field] || en.field)};${n(en.amount)};${c(en.note)}\n`; });
            csv += '\nHISTORICO DE ALTERACOES\nData/Hora;Descricao\n';
            (appState.auditLog || []).forEach(h => { csv += `${c(h.ts)};${c(h.text)}\n`; });

            downloadBlob(csv, 'text/csv;charset=utf-8;', `relatorio_financeiro_${appState.referenceDate}.csv`);
            markBackupDone();
            showToast('Planilha CSV exportada!');
        }

        function confirmResetZero() {
            openConfirmModal(
                'Zerar Todos os Dados',
                'Isso apagará todos os valores, empréstimos e históricos atuais. Uma cópia de segurança automática será mantida em "Backups". Deseja continuar?',
                () => {
                    createAutoSnapshot(true);
                    pushUndoSnapshot();
                    const keepLog = appState.auditLog || [];
                    appState = createZeroData();
                    appState.auditLog = keepLog;
                    logChange('Sistema zerado (cópia de segurança mantida em Backups)');
                    window.appState = appState;
                    saveState({ trackChange: false });
                    renderAll();
                    showToast('Sistema zerado e pronto para preenchimento manual!', 'info');
                }
            );
        }

        function getTheme() {
            const h = document.documentElement;
            if (!h.classList.contains('dark')) return 'light';
            return h.classList.contains('theme-black') ? 'black' : 'default';
        }

        function syncThemeIcon() {
            const t = getTheme();
            const icon = document.getElementById('theme-icon');
            if (icon) {
                icon.className = 'ph-bold ' + (t === 'light' ? 'ph-sun' : t === 'black' ? 'ph-moon-stars' : 'ph-moon') + ' text-base';
            }
            document.querySelectorAll('#theme-menu .theme-opt').forEach(btn => {
                const on = btn.dataset.theme === t;
                btn.setAttribute('aria-checked', on ? 'true' : 'false');
                btn.classList.toggle('bg-slate-100', on);
                btn.classList.toggle('dark:bg-slate-800', on);
                btn.querySelector('.theme-check').classList.toggle('hidden', !on);
            });
        }

        function closeThemeMenu() {
            document.getElementById('theme-menu').classList.add('hidden');
            document.getElementById('theme-toggle').setAttribute('aria-expanded', 'false');
        }

        function toggleThemeMenu() {
            const menu = document.getElementById('theme-menu');
            const open = menu.classList.contains('hidden');
            menu.classList.toggle('hidden', !open);
            document.getElementById('theme-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
        }

        function setTheme(t) {
            if (window.__applyTheme) window.__applyTheme(t);
            storageSet(THEME_KEY, t);
            syncThemeIcon();
            closeThemeMenu();
            if (!document.getElementById('view-graficos').classList.contains('hidden')) {
                renderCharts(calculateFinancialMetrics());
            }
            if (!document.getElementById('view-cartoes').classList.contains('hidden')) renderCardsTab();
        }

        document.getElementById('theme-toggle').addEventListener('click', (e) => {
            e.stopPropagation();
            toggleThemeMenu();
        });
        document.addEventListener('click', (e) => {
            const picker = document.getElementById('theme-picker');
            if (picker && !picker.contains(e.target)) closeThemeMenu();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeThemeMenu();
        });

        // =========================================================================
        // 9. BACKUPS AUTOMÁTICOS E RESTAURAÇÃO
        //    (a) cópias rotativas no navegador  (b) arquivo no disco (File System Access)
        //    (c) armazenamento persistente      (d) lembrete por tempo/alterações
        // =========================================================================
        const BACKUPS_KEY = 'financas_pro_backups_v1';
        const MAX_BACKUPS = 7;
        const SNAPSHOT_MIN_INTERVAL = 10 * 60 * 1000;
        let backupFileHandle = null;
        let fileStatus = 'none'; // none | ok | needs-permission | error
        let lastFileBackup = '';
        let fileSyncReady = false;
        let fileWriteTimer = null;

        function getBackups() {
            try { return JSON.parse(localStorage.getItem(BACKUPS_KEY) || '[]'); } catch (e) { return []; }
        }

        function createAutoSnapshot(force = false) {
            try {
                const list = getBackups();
                if (!force && list[0] && Date.now() - list[0].ts < SNAPSHOT_MIN_INTERVAL) return;
                list.unshift({ ts: Date.now(), label: formatDateTimeNowBR(), data: JSON.stringify(appState) });
                while (list.length > MAX_BACKUPS) list.pop();
                localStorage.setItem(BACKUPS_KEY, JSON.stringify(list));
            } catch (err) { console.warn('Falha ao criar cópia automática:', err); }
        }

        function afterSaveHooks() {
            createAutoSnapshot(false);
            scheduleFileBackup();
        }

        // --- IndexedDB (guarda o "ponteiro" do arquivo vinculado) ---
        function idbOpen() {
            return new Promise((res, rej) => {
                const r = indexedDB.open('financas_pro_meta', 1);
                r.onupgradeneeded = () => r.result.createObjectStore('kv');
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
            });
        }
        async function idbGet(k) {
            const db = await idbOpen();
            return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        }
        async function idbSet(k, v) {
            const db = await idbOpen();
            return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
        }
        async function idbDel(k) {
            const db = await idbOpen();
            return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
        }

        // --- Arquivo de backup automático ---
        async function writeBackupFile() {
            if (!backupFileHandle || !fileSyncReady) return false;
            try {
                const perm = await backupFileHandle.queryPermission({ mode: 'readwrite' });
                if (perm !== 'granted') { fileStatus = 'needs-permission'; updateBackupStatusUI(); return false; }
                appState.changesSinceBackup = 0;
                appState.lastBackupAt = Date.now();
                storageSet(STORAGE_KEY, JSON.stringify(appState));
                const w = await backupFileHandle.createWritable();
                await w.write(JSON.stringify(appState, null, 2));
                await w.close();
                fileStatus = 'ok';
                lastFileBackup = formatDateTimeNowBR();
                updateBackupStatusUI();
                return true;
            } catch (err) {
                console.warn('Falha ao gravar arquivo de backup:', err);
                fileStatus = 'error';
                updateBackupStatusUI();
                return false;
            }
        }

        function scheduleFileBackup() {
            if (!backupFileHandle || !fileSyncReady) return;
            clearTimeout(fileWriteTimer);
            fileWriteTimer = setTimeout(writeBackupFile, 1500);
        }

        async function linkBackupFile() {
            if (!window.showSaveFilePicker) { showToast('Este navegador não grava arquivos automaticamente. Use Chrome/Edge ou exporte o JSON.', 'info'); return; }
            try {
                const h = await window.showSaveFilePicker({
                    suggestedName: 'financaspro_backup_automatico.json',
                    types: [{ description: 'Backup JSON', accept: { 'application/json': ['.json'] } }]
                });
                backupFileHandle = h;
                fileSyncReady = true;
                await idbSet('backupHandle', h);
                await writeBackupFile();
                showToast(`Arquivo "${h.name}" vinculado. Backup automático ativo!`);
            } catch (err) {
                if (err && err.name !== 'AbortError') showToast('Não foi possível vincular o arquivo.', 'error');
            }
            updateBackupStatusUI();
            renderBackupModal();
        }

        async function reauthorizeBackupFile() {
            if (!backupFileHandle) return;
            try {
                const perm = await backupFileHandle.requestPermission({ mode: 'readwrite' });
                if (perm === 'granted') { fileSyncReady = true; await writeBackupFile(); showToast('Backup automático reativado.'); }
            } catch (err) { showToast('Permissão negada.', 'error'); }
            renderBackupModal();
        }

        async function unlinkBackupFile() {
            backupFileHandle = null; fileStatus = 'none'; fileSyncReady = false;
            try { await idbDel('backupHandle'); } catch (e) { reportError('Limpar vínculo com o arquivo de backup', e); }
            updateBackupStatusUI();
            renderBackupModal();
            showToast('Arquivo desvinculado.', 'info');
        }

        function updateBackupStatusUI() {
            window.__fileBackupActive = (fileStatus === 'ok');
            const badge = document.getElementById('sync-status-badge');
            // Quando a sincronização na nuvem está ativa, ela é a dona do indicador (evita os dois sistemas se sobrescreverem)
            if (badge && !window.__cloudOwnsBadge) {
                const base = 'text-xs font-semibold px-2 py-0.5 rounded-full border ';
                if (fileStatus === 'ok') {
                    badge.textContent = 'Salvo + Arquivo';
                    badge.className = base + 'text-emerald-600 dark:text-emerald-400 border-slate-200';
                } else if (fileStatus === 'needs-permission' || fileStatus === 'error') {
                    badge.textContent = 'Reativar Backup';
                    badge.className = base + 'text-amber-600 dark:text-amber-400 border-slate-200';
                } else {
                    badge.textContent = 'Salvo Localmente';
                    badge.className = base + 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20';
                }
            }
            updateBackupReminderBanner();
        }

        // --- Modal ---
        function openBackupModal() {
            renderBackupModal();
            const modal = document.getElementById('backup-modal');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }
        function closeBackupModal() {
            const modal = document.getElementById('backup-modal');
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }

        function renderBackupModal() {
            const st = document.getElementById('backup-file-status');
            const btn = 'px-3 py-1.5 rounded-lg text-xs font-semibold transition ';
            if (!window.showSaveFilePicker) {
                st.innerHTML = `<span class="text-slate-500 dark:text-slate-400">Seu navegador não permite gravar arquivo automaticamente (use Chrome ou Edge no computador). Exporte o JSON regularmente.</span>`;
            } else if (!backupFileHandle) {
                st.innerHTML = `<div class="text-slate-500 dark:text-slate-400">Nenhum arquivo vinculado.</div>
                    <button data-on-click="linkBackupFile()" class="${btn}bg-indigo-600 hover:bg-indigo-700 text-white">Escolher onde salvar o backup</button>`;
            } else {
                const label = fileStatus === 'ok' ? `<span class="text-emerald-600 dark:text-emerald-400 font-semibold">Ativo</span>${lastFileBackup ? ' · último: ' + esc(lastFileBackup) : ''}`
                    : fileStatus === 'needs-permission' ? '<span class="text-amber-600 dark:text-amber-400 font-semibold">Aguardando sua autorização</span>'
                    : '<span class="text-rose-600 dark:text-rose-400 font-semibold">Erro ao gravar</span>';
                st.innerHTML = `<div>Arquivo: <strong>${esc(backupFileHandle.name)}</strong> — ${label}</div>
                    <div class="flex flex-wrap gap-2">
                        ${fileStatus !== 'ok' ? `<button data-on-click="reauthorizeBackupFile()" class="${btn}bg-amber-500 hover:bg-amber-600 text-white">Reativar</button>` : `<button data-on-click="writeBackupFileAndRefresh()" class="${btn}bg-emerald-600 hover:bg-emerald-700 text-white">Gravar agora</button>`}
                        <button data-on-click="linkBackupFile()" class="${btn}bg-slate-200 dark:bg-slate-700 hover:opacity-90">Trocar arquivo</button>
                        <button data-on-click="unlinkBackupFile()" class="${btn}bg-slate-200 dark:bg-slate-700 hover:opacity-90">Desvincular</button>
                    </div>`;
            }

            const list = getBackups();
            const box = document.getElementById('backup-snapshots-list');
            box.innerHTML = list.length === 0
                ? `<div class="text-slate-400 italic">Nenhuma cópia ainda. Elas são criadas automaticamente enquanto você usa o sistema.</div>`
                : list.map((b, i) => `
                    <div class="flex items-center justify-between py-1.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                        <span class="text-slate-600 dark:text-slate-300">${esc(b.label)}</span>
                        <button data-on-click="restoreSnapshot(${i})" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition">Restaurar</button>
                    </div>`).join('');
        }

        function restoreSnapshot(i) {
            const b = getBackups()[i];
            if (!b) return;
            openConfirmModal('Restaurar Cópia', `Substituir os dados atuais pela cópia de ${b.label}? Os dados atuais serão guardados como nova cópia antes.`, () => {
                try {
                    const restored = normalizeState({ ...createZeroData(), ...safeParseJSON(b.data) });
                    createAutoSnapshot(true);
                    pushUndoSnapshot();
                    appState = restored;
                    window.appState = appState;
                    logChange(`Cópia restaurada (${b.label})`);
                    saveState({ trackChange: false });
                    renderAll();
                    closeBackupModal();
                    showToast('Cópia restaurada com sucesso!');
                } catch (err) { showToast('Cópia corrompida.', 'error'); }
            });
        }

        async function initBackupSystem() {
            try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { reportError('Pedir armazenamento persistente', e); }
            try {
                if (window.showSaveFilePicker) {
                    const h = await idbGet('backupHandle');
                    if (h) {
                        backupFileHandle = h;
                        const perm = await h.queryPermission({ mode: 'readwrite' });
                        if (perm === 'granted') {
                            // Se os dados locais sumiram mas o arquivo existe, oferece restaurar em vez de sobrescrever
                            if (!window.__loadedFromStorage) {
                                try {
                                    const text = await (await h.getFile()).text();
                                    const fromFile = safeParseJSON(text);
                                    if (Array.isArray(fromFile.months) && Array.isArray(fromFile.loans)) {
                                        openConfirmModal('Restaurar do Arquivo de Backup', `Os dados do navegador estão vazios, mas o arquivo "${h.name}" tem um backup. Restaurar agora?`, () => {
                                            appState = normalizeState({ ...createZeroData(), ...fromFile });
                                            window.appState = appState;
                                            saveState({ trackChange: false });
                                            renderAll();
                                            fileSyncReady = true;
                                            writeBackupFile();
                                            showToast('Dados restaurados do arquivo de backup!');
                                        });
                                        fileStatus = 'needs-permission';
                                        return;
                                    }
                                } catch (e) { reportError('Restaurar dados do arquivo de backup', e); }
                            }
                            fileSyncReady = true;
                            await writeBackupFile();
                        } else {
                            fileStatus = 'needs-permission';
                        }
                    }
                }
            } catch (err) { console.warn(err); }
            finally { updateBackupStatusUI(); }
        }

        window.addEventListener('DOMContentLoaded', () => {
            syncThemeIcon();
            syncPrivacyIcon();
            // Corrige lançamentos parcelados criados por versões anteriores que foram
            // gravados indevidamente como despesas. Parcelado aqui é entrada (1ª parcela).
            let migratedParcelados = false;
            (appState.entries || []).forEach(en => {
                if (en && en.seriesId && String(en.seriesId).startsWith('parcelado-') && en.field === 'despesas') {
                    en.field = 'parc1';
                    en.amount = Math.abs(Number(en.amount) || 0);
                    migratedParcelados = true;
                }
            });
            if (migratedParcelados) saveState();
            toggleDatedInstallments();
            renderAll();
            try {
                const lastTab = localStorage.getItem(TAB_KEY);
                if (lastTab && document.getElementById(`view-${lastTab}`)) switchTab(lastTab);
            } catch (e) { reportError('Restaurar a última aba aberta', e); }
            initBackupSystem();
            setInterval(syncReferenceDate, 60000);
            document.addEventListener('visibilitychange', () => { if (!document.hidden) syncReferenceDate(); });
            window.addEventListener('focus', syncReferenceDate);

            // Sincronização entre abas abertas
            window.addEventListener('storage', (e) => {
                if (e.key === STORAGE_KEY && e.newValue) {
                    appState = loadState();
                    window.appState = appState;
                    renderAll();
                    showToast('Dados sincronizados com outra aba aberta.', 'info');
                }
            });

            // Atalhos: Esc fecha modais | Ctrl+Z desfaz última ação fora de campos de texto
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    if (!document.getElementById('confirm-modal').classList.contains('hidden')) closeConfirmModal();
                    else if (!document.getElementById('payment-modal').classList.contains('hidden')) closePaymentModal();
                    else if (!document.getElementById('backup-modal').classList.contains('hidden')) closeBackupModal();
                    else if (!document.getElementById('note-modal').classList.contains('hidden')) closeNoteModal();
                    else if (!document.getElementById('renew-modal').classList.contains('hidden')) closeRenewModal();
                    return;
                }
                if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
                    const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
                    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && undoStack.length > 0) {
                        e.preventDefault();
                        undoLastAction();
                    }
                }
            });
            [
                ['confirm-modal', closeConfirmModal],
                ['payment-modal', closePaymentModal],
                ['backup-modal', closeBackupModal],
                ['note-modal', closeNoteModal],
                ['renew-modal', closeRenewModal]
            ].forEach(([id, fn]) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('click', (e) => { if (e.target === e.currentTarget) fn(); });
            });
        });
    
        // ===== Ajustes: máscara com sinal, alertas, histórico =====
        function num(v) {
            if (typeof v === 'number') return v;
            const r = MoneyInput.parse(v);
            return r === null ? NaN : r;
        }
        function fmtIn(v) {
            v = Number(v) || 0;
            return (v < 0 ? '-' : '') + Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        // ===== Lançamentos com data (ponto 5: caixa por data) =====
        const DATED_LABELS = { parc1: 'Parcelado', parc2: 'Parcelado', adicional: 'Adicional', rendimentos: 'Rendimento', despesas: 'Despesa (−)', retiradas: 'Retirada (−)' };

        function datedSum(monthId, field) {
            return round2((appState.entries || []).filter(e => (e.date || '').startsWith(monthId) && e.field === field).reduce((a, e) => a + round2(e.amount || 0), 0));
        }

        function ensureMonthExists(id) {
            if (appState.months.some(m => m.id === id)) return;
            const names = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
            const [y, mo] = id.split('-');
            appState.months.push({ id, label: `${names[parseInt(mo, 10) - 1]}/${y}`, parc1: 0, parc2: 0, adicional: 0, rendimentos: 0, despesas: 0, cartao: 0, retiradas: 0 });
            appState.months.sort((a, b) => (a.id < b.id ? -1 : 1));
        }

        function toggleDatedInstallments() {
            const type = document.getElementById('ent-type');
            const wrap = document.getElementById('ent-installments-wrap');
            const amount = document.getElementById('ent-amount');
            if (!type || !wrap) return;
            const parcelado = type.value === 'parcelado';
            // Usa também display inline para evitar conflito com regras responsivas do formulário.
            wrap.classList.toggle('hidden', !parcelado);
            wrap.style.display = parcelado ? 'block' : 'none';
            if (amount) amount.placeholder = parcelado ? 'Valor total (R$)' : 'Valor (R$)';
        }

        function addDatedEntry(e) {
            e.preventDefault();
            const date = document.getElementById('ent-date').value || appState.referenceDate;
            const selectedType = document.getElementById('ent-type').value;
            const note = document.getElementById('ent-note').value.trim();
            const total = round2(Math.abs(num(document.getElementById('ent-amount').value) || 0));
            if (!(total > 0)) { showToast('Informe um valor total maior que zero.', 'error'); return; }

            const isInstallment = selectedType === 'parcelado';
            const installments = isInstallment ? Number.parseInt(document.getElementById('ent-installments').value, 10) : 1;
            if (isInstallment && (!Number.isInteger(installments) || installments < 1 || installments > 120)) {
                showToast('Informe uma quantidade de parcelas entre 1 e 120.', 'error'); return;
            }

            pushUndoSnapshot();
            appState.entries = appState.entries || [];
            const seriesId = isInstallment ? 'parcelado-' + Date.now() : null;
            const cents = Math.round(Math.abs(total) * 100);
            const baseCents = Math.floor(cents / installments);
            const field = isInstallment ? 'parc1' : selectedType;
            for (let i = 0; i < installments; i++) {
                const installmentCents = baseCents + (i === installments - 1 ? cents - baseCents * installments : 0);
                const installmentDate = isInstallment ? addMonthsClamped(date, i) : date;
                const amount = round2(installmentCents / 100) * (selectedType === 'despesas' || selectedType === 'retiradas' ? -1 : 1);
                ensureMonthExists(installmentDate.slice(0, 7));
                appState.entries.push({
                    id: 'ent-' + Date.now() + '-' + i,
                    date: installmentDate,
                    field,
                    amount,
                    note,
                    ...(isInstallment ? { seriesId, installmentIndex: i + 1, installmentCount: installments } : {})
                });
            }

            const label = isInstallment ? 'Parcelado' : DATED_LABELS[field];
            logChange(isInstallment
                ? `Lançamento parcelado: ${formatBRL(total)} em ${installments}x de ${formatBRL(baseCents / 100)} (ajuste de centavos na última), a partir de ${formatDateBR(date)}${note ? ' — ' + note : ''}`
                : `Lançamento datado: ${label} ${formatBRL(total)} em ${formatDateBR(date)}${note ? ' — ' + note : ''}`);
            document.getElementById('ent-amount').value = '';
            document.getElementById('ent-note').value = '';
            document.getElementById('ent-installments').value = '';
            toggleDatedInstallments();
            saveState();
            renderAll();
            showToast(isInstallment
                ? `${installments} parcelas de ${label.toLowerCase()} lançadas. Valor total: ${formatBRL(total)}.`
                : `${label} de ${formatBRL(total)} lançada em ${formatDateBR(date)}.`);
        }

        function updateDatedEntryDate(id, value) {
            const en = (appState.entries || []).find(x => x.id === id);
            if (!en || !value || value === en.date) return;
            pushUndoSnapshot();
            logChange(`Lançamento datado (${DATED_LABELS[en.field]} ${formatBRL(en.amount)}): data ${formatDateBR(en.date)} → ${formatDateBR(value)}`);
            en.date = value;
            ensureMonthExists(value.slice(0, 7));
            saveState();
            renderAll();
        }

        function deleteDatedEntry(id) {
            const en = (appState.entries || []).find(x => x.id === id);
            if (!en) return;
            openConfirmModal('Excluir lançamento', `Excluir ${DATED_LABELS[en.field]} de ${formatBRL(en.amount)} em ${formatDateBR(en.date)}?`, () => {
                pushUndoSnapshot();
                appState.entries = appState.entries.filter(x => x.id !== id);
                logChange(`Lançamento datado excluído: ${DATED_LABELS[en.field]} ${formatBRL(en.amount)} (${formatDateBR(en.date)})${en.note ? ' — ' + en.note : ''}`);
                saveState();
                renderAll();
                showToast('Lançamento excluído.', 'info');
            });
        }

        function renderDatedEntries(m) {
            const box = document.getElementById('dated-entries-list');
            if (!box) return;
            const dateEl = document.getElementById('ent-date');
            if (dateEl && !dateEl.value) dateEl.value = m.refDate;
            const list = (appState.entries || []).slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1)));
            box.innerHTML = list.length === 0
                ? `<div class="text-slate-400 italic py-2">Nenhum lançamento datado ainda.</div>`
                : list.map(en => {
                    const neg = en.amount < 0;
                    const fut = en.date > m.refDate;
                    const installmentLabel = en.installmentIndex && en.installmentCount ? ` (${en.installmentIndex}/${en.installmentCount})` : '';
                    return `<div class="dated-entry-row flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2 py-2.5 border-b border-slate-100 dark:border-slate-800 ${fut ? 'opacity-75' : ''}">
                        <div class="dated-entry-main flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 w-full sm:flex-1">
                            <input type="date" value="${esc(en.date)}" data-on-change="updateDatedEntryDate('${en.id}', this.value)" class="dated-entry-date bg-transparent text-xs focus:outline-none shrink-0">
                            ${fut ? '<span class="text-xs text-slate-500 dark:text-slate-400">Futuro</span>' : ''}
                            <span class="font-semibold ${neg ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}">${DATED_LABELS[en.field] || esc(en.field)}${installmentLabel}</span>
                            ${en.note ? `<span class="text-slate-400 min-w-0 break-words">${esc(en.note)}</span>` : ''}
                        </div>
                        <div class="dated-entry-value flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto sm:shrink-0">
                            <span class="money-val tabular-nums font-semibold whitespace-nowrap ${neg ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}">${formatBRL(en.amount)}</span>
                            <button data-on-click="deleteDatedEntry('${en.id}')" class="p-1 text-slate-400 hover:text-rose-500 transition shrink-0" title="Excluir"><i class="ph-bold ph-trash"></i></button>
                        </div>
                    </div>`;
                }).join('');
        }

        function logChange(text) {
            appState.auditLog = appState.auditLog || [];
            appState.auditLog.unshift({ ts: formatDateTimeNowBR(), text });
            if (appState.auditLog.length > 1000) appState.auditLog.length = 1000;
        }
        function renderAuditLog() {
            const el = document.getElementById('audit-log-list');
            if (!el) return;
            const q = (document.getElementById('audit-log-search')?.value || '').trim().toLowerCase();
            const l = (appState.auditLog || []).filter(x => !q || String(x.text || '').toLowerCase().includes(q) || String(x.ts || '').toLowerCase().includes(q));
            el.innerHTML = l.length ? l.map(x => `<div class="flex justify-between gap-3 py-2 border-b border-slate-100 dark:border-slate-800"><span>${esc(x.text)}</span><span class="text-slate-400 shrink-0">${esc(x.ts)}</span></div>`).join('')
                : `<div class="text-slate-400 italic">${q ? 'Nenhuma alteração encontrada para essa busca.' : 'Nenhuma alteração registrada ainda.'}</div>`;
        }
        function renderDueAlerts(m) {
            const host = document.getElementById('due-alert-popup-content');
            const float = document.getElementById('due-alert-float');
            const count = document.getElementById('due-alert-count');
            if (!host || !float || !count) return;
            if (document.activeElement && (document.activeElement.id || '').startsWith('due-')) return;
            const day = d => new Date(d + 'T00:00:00');
            const items = m.computedLoans
                .filter(l => !l.isFuture && l.remainingToday > 0.005 && l.dueDate)
                .map(l => ({ l, d: Math.round((day(l.dueDate) - day(m.refDate)) / 864e5) }))
                .filter(x => x.d <= 7).sort((a, b) => a.d - b.d);
            if (!items.length) {
                float.classList.add('hidden');
                host.replaceChildren();
                closeDueAlertsPopup();
                return;
            }
            float.classList.remove('hidden');
            count.textContent = items.length > 99 ? '99+' : String(items.length);
            const tag = d => d < 0 ? ['Atrasado há ' + (-d) + ' dia(s)', 'border-slate-200', 'text-rose-400']
                : d === 0 ? ['Vence hoje', 'border-slate-200', 'text-amber-400']
                : d <= 2 ? ['Vence em ' + d + ' dia(s)', 'bg-orange-500/10 border-orange-500/30', 'bg-orange-500/20 text-orange-400']
                : ['Vence em ' + d + ' dia(s)', 'border-sky-500/30', 'text-slate-900'];
            const totalDue = items.reduce((sum, x) => sum + x.l.remainingToday, 0);
            host.innerHTML = `<div class="flex items-start justify-between gap-3 px-1 pb-3 mb-2 border-b border-slate-200 dark:border-slate-700">
                <div class="min-w-0"><h3 class="text-sm font-bold text-slate-900 dark:text-white">Vencimentos de Empréstimos</h3><p class="text-xs text-slate-500 dark:text-slate-400">Próximos 7 dias e atrasados</p></div>
                <div class="text-right shrink-0"><div class="text-sm font-semibold text-slate-900 dark:text-white whitespace-nowrap tabular-nums">${formatBRL(totalDue)}</div><div class="text-xs text-slate-500 dark:text-slate-400">${items.length} ${items.length === 1 ? 'item' : 'itens'}</div></div>
            </div>
            <div class="space-y-2">${items.map(({ l, d }) => { const [t, c, chip] = tag(d); return `<article class="rounded-xl border ${c} p-3">
                <div class="flex items-center justify-between gap-2"><span class="font-bold text-sm text-slate-900 dark:text-white break-words min-w-0">${esc(l.name)}</span><span class="font-semibold text-sm text-slate-900 dark:text-white whitespace-nowrap tabular-nums">${formatBRL(l.remainingToday)}</span></div>
                <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs"><span class="px-2 py-0.5 rounded-full font-bold ${chip}">${t}</span><span class="text-slate-500 dark:text-slate-400">Venc. ${formatDateBR(l.dueDate)}</span></div>
                <div class="grid grid-cols-2 gap-2 mt-2.5">
                    <button type="button" data-id="${esc(l.id)}" data-on-click="closeDueAlertsPopup(); openPaymentModal(this.dataset.id)" class="min-h-9 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition">Receber</button>
                    <button type="button" data-on-click="toggleNextSiblingHidden(this)" class="min-h-9 px-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-xs font-semibold transition">Alterar data</button>
                    <div class="hidden col-span-2 flex items-center gap-2">
                        <input type="date" id="due-${esc(l.id)}" value="${esc(l.dueDate)}" title="Novo vencimento" class="flex-1 min-w-0 min-h-9 px-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-sm">
                        <button type="button" data-id="${esc(l.id)}" data-on-click="changeDueFromAlertRow(this)" class="min-h-9 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold">Salvar</button>
                    </div>
                </div>
            </article>`; }).join('')}</div>`;
        }

        function toggleDueAlertsPopup() {
            const popup = document.getElementById('due-alert-popup');
            const btn = document.getElementById('due-alert-toggle');
            if (!popup || !btn) return;
            const opening = popup.classList.contains('hidden');
            popup.classList.toggle('hidden', !opening);
            btn.setAttribute('aria-expanded', String(opening));
            setDueAlertButtonState(opening);
        }
        // Sino quando fechado; "X" quando aberto. A transição é feita em CSS (atributo data-open).
        function setDueAlertButtonState(open) {
            const btn = document.getElementById('due-alert-toggle');
            if (!btn) return;
            btn.dataset.open = open ? 'true' : 'false';
            btn.setAttribute('aria-label', open ? 'Fechar vencimentos de empréstimos' : 'Ver vencimentos de empréstimos');
        }
        function closeDueAlertsPopup() {
            const popup = document.getElementById('due-alert-popup');
            const btn = document.getElementById('due-alert-toggle');
            if (popup) popup.classList.add('hidden');
            if (btn) btn.setAttribute('aria-expanded', 'false');
            setDueAlertButtonState(false);
        }
        document.addEventListener('click', event => {
            const wrap = document.getElementById('due-alert-float');
            if (wrap && !wrap.contains(event.target)) closeDueAlertsPopup();
        });
        document.addEventListener('keydown', event => { if (event.key === 'Escape') closeDueAlertsPopup(); });

        function changeDueFromAlert(id, v) {
            const i = appState.loans.findIndex(x => x.id === id);
            if (i < 0 || !v) return;
            const loan = appState.loans[i];
            if (loan.date && v < loan.date) { showToast('O vencimento não pode ser anterior à data do empréstimo.', 'error'); renderAll(); return; }
            updateLoanField(i, 'dueDate', v);
            closeDueAlertsPopup();
            showToast(`Vencimento de ${loan.name} alterado para ${formatDateBR(v)}.`);
        }
    
        function startLoanMergeMode() {
            if ((appState.loans || []).length < 2) {
                showToast('É preciso ter pelo menos 2 empréstimos cadastrados para unificar.', 'info');
                return;
            }
            loanMergeMode = true;
            renderAll();
        }
        function cancelLoanMergeMode() {
            loanMergeMode = false;
            renderAll();
        }
        function updateMergeBar() {
            const bar = document.getElementById('loan-merge-bar');
            const toggleBtn = document.getElementById('btn-toggle-merge-mode');
            const confirmBtn = document.getElementById('btn-confirm-merge');
            const countEl = document.getElementById('loan-merge-count');
            if (!bar) return;
            if (toggleBtn) toggleBtn.classList.toggle('hidden', loanMergeMode);
            if (!loanMergeMode) {
                bar.classList.add('hidden');
                bar.classList.remove('flex');
                if (countEl) countEl.textContent = '';
                return;
            }
            const n = document.querySelectorAll('.loan-sel:checked').length;
            bar.classList.remove('hidden');
            bar.classList.add('flex');
            if (countEl) {
                countEl.textContent = n === 0
                    ? 'Selecione 2 ou mais empréstimos da mesma pessoa para unificar'
                    : n === 1
                        ? '1 empréstimo selecionado (selecione pelo menos mais 1 da mesma pessoa)'
                        : `${n} empréstimos selecionados`;
            }
            if (confirmBtn) confirmBtn.disabled = n < 2;
        }
        function mergeSelectedLoans() {
            const ids = [...document.querySelectorAll('.loan-sel:checked')].map(c => c.value);
            const sel = appState.loans.filter(l => ids.includes(l.id));
            if (sel.length < 2) return;
            const nm = l => String(l.name || '').trim().toUpperCase();
            if (new Set(sel.map(nm)).size > 1) { showToast('Só é possível unificar empréstimos da mesma pessoa.', 'error'); return; }
            const ref = appState.referenceDate || getTodayISO();
            if (sel.some(l => l.date && l.date > ref)) { showToast('Há empréstimo futuro na seleção. Unifique depois que ele ocorrer.', 'error'); return; }
            const m = calculateFinancialMetrics();
            const cl = sel.map(l => m.computedLoans.find(c => c.id === l.id));
            const sum = k => round2(cl.reduce((a, c) => a + c[k], 0));
            const principal = sum('principal'), totalDue = sum('totalDue'), interest = sum('interestAmount');
            const rate = principal > 0 ? round2(interest / principal * 100) : 0;
            let exceptional = Money.sub(totalDue, principal, round2(principal * rate / 100));
            if (Math.abs(exceptional) < 0.01) exceptional = 0;
            const dates = sel.map(l => l.date).filter(Boolean).sort();
            const dues = sel.map(l => l.dueDate).filter(Boolean).sort();
            const base = appState.loans.find(l => ids.includes(l.id) && l.date === dates[0]) || sel[0];
            const dueNew = dues.length ? dues[dues.length - 1] : '';
            openConfirmModal('Unificar empréstimos',
                `Unificar ${sel.length} empréstimos de ${base.name} em um só: principal ${formatBRL(principal)}, juros ${rate}%` + (exceptional ? `, ajuste ${formatBRL(exceptional)}` : '') + `, total devido ${formatBRL(totalDue)}, data ${formatDateBR(dates[0])}, vencimento ${dueNew ? formatDateBR(dueNew) : '—'} (o mais distante). Pagamentos já recebidos são mantidos.`,
                () => {
                    pushUndoSnapshot();
                    (appState.loanPayments || []).forEach(p => { if (ids.includes(p.loanId)) { p.loanId = base.id; p.loanName = base.name; } });
                    base.principal = principal; base.interestRate = rate; base.exceptional = exceptional;
                    base.date = dates[0] || base.date; base.dueDate = dueNew;
                    base.paid = round2((appState.loanPayments || []).filter(p => p.loanId === base.id).reduce((a, p) => a + round2(p.amount), 0)) || round2(cl.reduce((a, c) => a + c.paid, 0));
                    appState.loans = appState.loans.filter(l => !ids.includes(l.id) || l.id === base.id);
                    loanMergeMode = false;
                    logChange(`Unificados ${sel.length} empréstimos de ${base.name}: principal ${formatBRL(principal)}, total ${formatBRL(totalDue)}`);
                    saveState(); renderAll();
                    showToast(`Empréstimos de ${base.name} unificados.`);
                });
        }

        // ===== Melhorias v2: Privacidade, Meta, Estorno, Eventos, Empréstimos =====
        function syncPrivacyIcon() {
            const icon = document.getElementById('privacy-icon');
            if (!icon) return;
            const blurred = document.documentElement.classList.contains('privacy-blur');
            icon.className = blurred ? 'ph-bold ph-eye-slash text-base text-indigo-600 dark:text-indigo-400' : 'ph-bold ph-eye text-base';
        }
        function togglePrivacyMode() {
            const blurred = document.documentElement.classList.toggle('privacy-blur');
            storageSet(PRIVACY_KEY, blurred ? '1' : '0');
            syncPrivacyIcon();
            showToast(blurred ? 'Modo privacidade ativado (valores ocultos).' : 'Valores visíveis novamente.', 'info');
        }

        function renderReserveGoal(m) {
            const goal = round2(appState.reserveGoal || 0);
            const summary = document.getElementById('goal-summary-text');
            const badge = document.getElementById('goal-pct-badge');
            const wrap = document.getElementById('goal-progress-wrap');
            const bar = document.getElementById('goal-progress-bar');
            const editBtn = document.getElementById('goal-edit-btn');
            if (!summary) return;
            if (goal <= 0) {
                summary.textContent = 'Defina um objetivo de patrimônio para acompanhar seu progresso';
                badge.classList.add('hidden');
                wrap.classList.add('hidden');
                if (editBtn) editBtn.textContent = 'Definir meta';
                return;
            }
            const pct = Math.max(0, Math.min(100, (m.netWorthToday / goal) * 100));
            const diff = Money.sub(goal, m.netWorthToday);
            summary.textContent = diff > 0
                ? `${formatBRL(m.netWorthToday)} de ${formatBRL(goal)} · faltam ${formatBRL(diff)}`
                : `${formatBRL(m.netWorthToday)} de ${formatBRL(goal)} · Meta atingida!`;
            badge.textContent = `${pct.toFixed(1).replace('.', ',')}%`;
            badge.classList.remove('hidden');
            wrap.classList.remove('hidden');
            bar.style.width = `${pct.toFixed(1)}%`;
            if (editBtn) editBtn.textContent = 'Editar meta';
        }
        function toggleGoalEditor(show) {
            const form = document.getElementById('goal-edit-form');
            const btn = document.getElementById('goal-edit-btn');
            const inp = document.getElementById('goal-input');
            if (!form || !btn) return;
            form.classList.toggle('hidden', !show);
            form.classList.toggle('flex', show);
            btn.classList.toggle('hidden', show);
            if (show && inp) {
                inp.value = appState.reserveGoal > 0 ? fmtIn(appState.reserveGoal) : '';
                inp.focus();
            }
        }
        function saveReserveGoal(e) {
            e.preventDefault();
            const val = round2(Math.max(0, num(document.getElementById('goal-input').value) || 0));
            pushUndoSnapshot();
            logChange(`Meta de reserva: ${formatBRL(appState.reserveGoal || 0)} → ${formatBRL(val)}`);
            appState.reserveGoal = val;
            toggleGoalEditor(false);
            saveState();
            renderAll();
            showToast(val > 0 ? `Meta de reserva definida para ${formatBRL(val)}.` : 'Meta de reserva removida.');
        }

        function renderYieldHistoryList() {
            const histList = document.getElementById('yield-history-list');
            if (!histList) return;
            const q = (document.getElementById('yield-history-search')?.value || '').trim().toLowerCase();
            const typeLabel = t => t === 'despesa' ? 'Desp.' : t === 'aporte_ajuste' ? 'Ajuste' : 'Rend.';
            const all = appState.yieldHistory || [];
            const filtered = all.filter(item => {
                if (!q) return true;
                const hay = `${item.monthLabel || ''} ${item.timestamp || ''} ${item.date || ''} ${typeLabel(item.entryType)}`.toLowerCase();
                return hay.includes(q);
            });
            if (filtered.length === 0) {
                histList.innerHTML = `<div class="text-slate-400 italic py-2">${q ? 'Nenhum registro encontrado para esse filtro.' : 'Nenhuma conciliação ou rendimento registrado ainda.'}</div>`;
            } else {
                histList.innerHTML = filtered.map(item => `
                    <div class="flex items-center justify-between gap-2 py-2 border-b border-slate-100 dark:border-slate-800 last:border-b-0">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="w-12 shrink-0 text-xs font-medium ${item.entryType === 'despesa' ? 'text-rose-600 dark:text-rose-400' : item.entryType === 'aporte_ajuste' ? 'text-slate-500 dark:text-slate-400' : 'text-emerald-600 dark:text-emerald-400'}">${typeLabel(item.entryType)}</span>
                            <span class="text-slate-500 dark:text-slate-400 truncate">${esc(item.timestamp || formatDateBR(item.date))} (${esc(item.monthLabel)})</span>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            <span class="font-medium tabular-nums ${item.diff >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${item.diff >= 0 ? '+' : ''}${formatBRL(item.diff)}</span>
                            <button type="button" data-id="${esc(item.id)}" data-on-click="reverseYieldEntry(this.dataset.id)" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Estornar este lançamento do mês"><i class="ph-bold ph-arrow-u-up-left"></i></button>
                        </div>
                    </div>
                `).join('');
            }
        }
        function reverseYieldEntry(id) {
            const item = (appState.yieldHistory || []).find(x => x.id === id);
            if (!item) return;
            openConfirmModal(
                'Estornar Lançamento',
                `Remover o lançamento de ${formatBRL(item.diff)} (${item.monthLabel}) do histórico e estornar o valor da tabela mensal?`,
                () => {
                    pushUndoSnapshot();
                    const targetMonth = appState.months.find(m => (item.monthId && m.id === item.monthId) || m.label === item.monthLabel);
                    if (targetMonth) {
                        if (item.entryType === 'despesa') targetMonth.despesas = Money.sub(targetMonth.despesas, item.diff);
                        else if (item.entryType === 'aporte_ajuste') targetMonth.adicional = Money.sub(targetMonth.adicional, item.diff);
                        else targetMonth.adicional = Money.sub(targetMonth.adicional, item.diff);
                    }
                    appState.yieldHistory = (appState.yieldHistory || []).filter(x => x.id !== id);
                    logChange(`Estorno de conciliação (${item.entryType || 'rendimento'}): ${formatBRL(item.diff)} em ${item.monthLabel}`);
                    saveState();
                    renderAll();
                    showToast(`Lançamento de ${formatBRL(item.diff)} estornado de ${item.monthLabel}.`, 'info');
                }
            );
        }

        function renderFutureEventsList() {
            const eventsList = document.getElementById('future-events-list');
            if (!eventsList) return;
            if (!appState.futureEvents || appState.futureEvents.length === 0) {
                eventsList.innerHTML = `<div class="text-xs text-slate-400 italic py-3">Nenhum evento futuro cadastrado. Adicione abaixo para simular cenários.</div>`;
                return;
            }
            eventsList.innerHTML = appState.futureEvents.map(evt => {
                if (editingFutureEventId === evt.id) {
                    return `
                        <form data-on-submit="saveFutureEventEdit(event, this.dataset.id)" data-id="${esc(evt.id)}" class="flex flex-wrap sm:flex-nowrap items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-indigo-50/70 dark:bg-indigo-950/40">
                            <input type="text" id="edit-evt-name" value="${esc(evt.name)}" required class="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold focus:outline-none">
                            <input data-money="signed" data-money-ref="entries" type="text" id="edit-evt-amount" inputmode="decimal" autocomplete="off" value="${fmtIn(evt.amount)}" required class="w-28 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs tabular-nums font-semibold text-right focus:outline-none">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold">OK</button>
                            <button type="button" data-on-click="cancelFutureEventEdit()" class="px-2 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-xs">X</button>
                        </form>
                    `;
                }
                return `
                    <div class="flex items-center justify-between gap-2 py-2.5 border-b border-slate-100 dark:border-slate-800 ${evt.active ? '' : 'opacity-60'} transition">
                        <label class="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0">
                            <input type="checkbox" ${evt.active ? 'checked' : ''} data-id="${esc(evt.id)}" data-on-change="toggleFutureEvent(this.dataset.id)" class="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer">
                            <span class="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">${esc(evt.name)}</span>
                        </label>
                        <div class="flex items-center gap-1.5 shrink-0">
                            <span class="text-xs font-medium tabular-nums mr-1 ${evt.amount >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${formatBRL(evt.amount)}</span>
                            <button type="button" data-id="${esc(evt.id)}" data-on-click="realizeFutureEvent(this.dataset.id)" class="p-1 text-slate-400 hover:text-emerald-500 transition" title="Dar baixa" aria-label="Dar baixa"><i class="ph-bold ph-check-circle"></i></button>
                            <button type="button" data-id="${esc(evt.id)}" data-on-click="startFutureEventEdit(this.dataset.id)" class="p-1 text-slate-400 hover:text-indigo-500 transition" title="Editar evento"><i class="ph-bold ph-pencil-simple"></i></button>
                            <button type="button" data-id="${esc(evt.id)}" data-on-click="deleteFutureEvent(this.dataset.id)" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Remover evento"><i class="ph-bold ph-trash"></i></button>
                        </div>
                    </div>
                `;
            }).join('');
        }
        function startFutureEventEdit(id) {
            editingFutureEventId = id;
            renderFutureEventsList();
            const inp = document.getElementById('edit-evt-name');
            if (inp) inp.focus();
        }
        function cancelFutureEventEdit() {
            editingFutureEventId = null;
            renderFutureEventsList();
        }
        function saveFutureEventEdit(e, id) {
            e.preventDefault();
            const evt = (appState.futureEvents || []).find(x => x.id === id);
            if (!evt) return;
            const name = document.getElementById('edit-evt-name').value.trim();
            const amount = round2(num(document.getElementById('edit-evt-amount').value) || 0);
            if (!name || amount === 0) return;
            pushUndoSnapshot();
            logChange(`Evento futuro editado: ${evt.name} (${formatBRL(evt.amount)}) → ${name} (${formatBRL(amount)})`);
            evt.name = name;
            evt.amount = amount;
            editingFutureEventId = null;
            saveState();
            renderAll();
            showToast(`Evento "${name}" atualizado.`);
        }
        // Baixa parcial ou total: vira lançamento com data, com o nome do evento na observação
        function realizeFutureEvent(id) {
            const evt = (appState.futureEvents || []).find(x => x.id === id);
            if (!evt) return;
            const rest = Math.abs(evt.amount);
            const field = evt.amount >= 0 ? 'adicional' : 'despesas';
            let sheet = document.getElementById('settle-sheet');
            if (!sheet) { sheet = document.createElement('dialog'); sheet.id = 'settle-sheet'; document.body.appendChild(sheet); }
            sheet.innerHTML = `<form method="dialog">
                <strong>Dar baixa: ${esc(evt.name)}</strong>
                <p>Falta ${formatBRL(rest)}. Entra em ${field === 'adicional' ? 'Adicional' : 'Despesas'}.</p>
                <label>Valor (R$)<input id="settle-amount" data-money data-money-ref="entries" type="text" inputmode="decimal" autocomplete="off" value="${esc(String(fmtIn(rest)))}"></label>
                <label>Data<input id="settle-date" type="date" value="${esc(appState.referenceDate)}"></label>
                <p class="settle-error" role="alert"></p>
                <div><button type="button" data-act="cancel">Cancelar</button><button type="button" data-act="ok">Dar baixa</button></div>
            </form>`;
            const fail = msg => { sheet.querySelector('.settle-error').textContent = msg; };
            const confirmSettle = () => {
                const value = round2(Math.abs(num(sheet.querySelector('#settle-amount').value) || 0));
                const date = sheet.querySelector('#settle-date').value;
                if (!(value > 0)) return fail('Informe um valor maior que zero.');
                if (value > rest) return fail(`O valor passa do que falta (${formatBRL(rest)}).`);
                if (!date) return fail('Informe a data.');
                pushUndoSnapshot();
                ensureMonthExists(date.slice(0, 7));
                const sign = field === 'adicional' ? 1 : -1;
                appState.entries = appState.entries || [];
                appState.entries.push({ id: 'ent-' + Date.now(), date, field, amount: value * sign, note: evt.name });
                const left = round2(rest - value);
                if (left > 0) evt.amount = left * sign;
                else appState.futureEvents = appState.futureEvents.filter(x => x.id !== id);
                logChange(`Baixa em evento futuro: ${evt.name} — ${formatBRL(value)} em ${formatDateBR(date)}`);
                sheet.close();
                saveState();
                renderAll();
                showToast(left > 0 ? `Baixa de ${formatBRL(value)}. Falta ${formatBRL(left)}.` : `"${evt.name}" baixado por completo.`);
            };
            sheet.querySelector('[data-act="ok"]').onclick = confirmSettle;
            sheet.querySelector('[data-act="cancel"]').onclick = () => sheet.close();
            sheet.querySelector('form').onsubmit = e => { e.preventDefault(); confirmSettle(); };
            sheet.showModal();
            sheet.querySelector('#settle-amount').select(); // digitar já substitui o valor
        }

        function setLoanFilter(f) {
            loanFilter = f;
            renderAll();
        }
        function setLoanSort(s) {
            loanSort = s;
            renderAll();
        }
        function toggleLoanGroupByPerson() {
            loanGroupByPerson = !loanGroupByPerson;
            const btn = document.getElementById('btn-group-person');
            if (btn) {
                btn.className = loanGroupByPerson
                    ? 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600 transition'
                    : 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition';
            }
            renderLoansByPersonPanel(calculateFinancialMetrics());
        }
        function renderLoansByPersonPanel(m) {
            const panel = document.getElementById('loans-by-person-panel');
            if (!panel) return;
            if (!loanGroupByPerson) { panel.classList.add('hidden'); return; }
            panel.classList.remove('hidden');
            const map = new Map();
            m.computedLoans.forEach(l => {
                const key = String(l.name || 'SEM NOME').trim().toUpperCase();
                if (!map.has(key)) map.set(key, { name: key, count: 0, principal: 0, paid: 0, remaining: 0 });
                const g = map.get(key);
                g.count++;
                g.principal = Money.add(g.principal, l.principal);
                g.paid = Money.add(g.paid, (l.isFuture ? 0 : l.paidAsOf));
                g.remaining = Money.add(g.remaining, (l.isFuture ? l.totalDue : l.remainingToday));
            });
            const groups = [...map.values()].sort((a, b) => b.remaining - a.remaining);
            if (!groups.length) {
                panel.innerHTML = '<div class="text-xs text-slate-400 italic">Nenhum empréstimo cadastrado.</div>';
                return;
            }
            panel.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-0">${groups.map(g => `
                <div class="py-3 border-b border-slate-100 dark:border-slate-800 text-xs">
                    <div class="flex items-center justify-between mb-1">
                        <span class="font-semibold text-slate-900 dark:text-white truncate">${esc(g.name)}</span>
                        <span class="text-xs text-slate-500 dark:text-slate-400">${g.count} reg.</span>
                    </div>
                    <div class="flex justify-between text-xs text-slate-500 dark:text-slate-400"><span>Emprestado:</span><span class="tabular-nums">${formatBRL(g.principal)}</span></div>
                    <div class="flex justify-between text-xs text-emerald-600 dark:text-emerald-400"><span>Recebido:</span><span class="tabular-nums">${formatBRL(g.paid)}</span></div>
                    <div class="flex justify-between text-xs font-semibold text-slate-900 dark:text-slate-100 pt-1 mt-1 border-t border-slate-100 dark:border-slate-800"><span>Saldo:</span><span class="tabular-nums">${formatBRL(g.remaining)}</span></div>
                </div>
            `).join('')}</div>`;
        }

        function openNoteModal(loanId) {
            const loan = (appState.loans || []).find(l => l.id === loanId);
            if (!loan) return;
            document.getElementById('note-loan-id').value = loan.id;
            document.getElementById('note-modal-subtitle').textContent = `Devedor: ${loan.name}`;
            document.getElementById('note-loan-text').value = loan.note || '';
            const modal = document.getElementById('note-modal');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            setTimeout(() => document.getElementById('note-loan-text').focus(), 30);
        }
        function closeNoteModal() {
            const modal = document.getElementById('note-modal');
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
        function submitLoanNote(e) {
            e.preventDefault();
            const id = document.getElementById('note-loan-id').value;
            const text = document.getElementById('note-loan-text').value.trim();
            const loan = (appState.loans || []).find(l => l.id === id);
            if (!loan) return;
            pushUndoSnapshot();
            loan.note = text;
            logChange(`Nota atualizada (${loan.name}): ${text || '(removida)'}`);
            closeNoteModal();
            saveState();
            renderAll();
            showToast('Observação salva.');
        }

        function copyLoanSummary(loanId) {
            const m = calculateFinancialMetrics();
            const loan = m.computedLoans.find(l => l.id === loanId);
            if (!loan) return;
            const rem = loan.isFuture ? loan.totalDue : loan.remainingToday;
            const lines = [
                'Resumo do empréstimo',
                `Total devido: ${formatBRL(loan.totalDue)}`,
                `Já pago: ${formatBRL(loan.paidAsOf || 0)}`,
                `Saldo restante: ${formatBRL(rem)}`,
                loan.dueDate ? `Vencimento: ${formatDateBR(loan.dueDate)}` : null
            ].filter(Boolean).join('\n');
            const done = () => showToast(`Resumo de ${loan.name} copiado!`);
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(lines).then(done).catch(() => fallbackCopy(lines, done));
            } else {
                fallbackCopy(lines, done);
            }
        }
        function fallbackCopy(text, cb) {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); cb(); } catch (e) { showToast('Não foi possível copiar automaticamente.', 'error'); }
            ta.remove();
        }

        function addOneMonthISO(iso) {
            const base = iso && iso.includes('-') ? iso : getTodayISO();
            const [y, m, d] = base.split('-').map(Number);
            const dt = new Date(y, m, d);
            if (dt.getMonth() !== (m % 12)) dt.setDate(0);
            return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        }
        function openRenewModal(loanId) {
            const m = calculateFinancialMetrics();
            const loan = m.computedLoans.find(l => l.id === loanId);
            if (!loan) return;
            document.getElementById('renew-loan-id').value = loan.id;
            document.getElementById('renew-modal-subtitle').textContent = `${loan.name} · Saldo atual: ${formatBRL(loan.remainingToday)}`;
            document.getElementById('renew-due-date').value = addOneMonthISO(loan.dueDate || m.refDate);
            document.getElementById('renew-due-date').min = loan.date || '';
            document.getElementById('renew-extra-interest').value = fmtIn(loan.interestAmount);
            document.getElementById('renew-pay-interest-now').checked = false;
            const modal = document.getElementById('renew-modal');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }
        function closeRenewModal() {
            const modal = document.getElementById('renew-modal');
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
        function submitLoanRenew(e) {
            e.preventDefault();
            const id = document.getElementById('renew-loan-id').value;
            const newDue = document.getElementById('renew-due-date').value;
            const extra = round2(Math.max(0, num(document.getElementById('renew-extra-interest').value) || 0));
            const payNow = document.getElementById('renew-pay-interest-now').checked;
            const loan = (appState.loans || []).find(l => l.id === id);
            if (!loan || !newDue) return;
            if (loan.date && newDue < loan.date) {
                showToast('O novo vencimento não pode ser anterior à data do empréstimo.', 'error');
                return;
            }
            pushUndoSnapshot();
            const oldDue = loan.dueDate;
            loan.dueDate = newDue;
            if (extra > 0) loan.exceptional = Money.add((loan.exceptional || 0), extra);
            if (payNow && extra > 0) {
                const payDate = appState.referenceDate || getTodayISO();
                appState.loanPayments = appState.loanPayments || [];
                appState.loanPayments.unshift({ id: 'pay-' + Date.now(), loanId: loan.id, loanName: loan.name, date: payDate, amount: extra });
                loan.paid = round2(appState.loanPayments.filter(p => p.loanId === loan.id).reduce((a, p) => a + round2(p.amount), 0));
            }
            logChange(`Renovação (${loan.name}): venc. ${formatDateBR(oldDue)} → ${formatDateBR(newDue)}${extra > 0 ? `, +${formatBRL(extra)} juros` : ''}${payNow && extra > 0 ? ' (pago)' : ''}`);
            closeRenewModal();
            saveState();
            renderAll();
            showToast(`Empréstimo de ${loan.name} renovado para ${formatDateBR(newDue)}!`);
        }

        // =========================================================================
        // 10. CARTÕES DE CRÉDITO (NUBANK / MERCADO PAGO) & CATEGORIZAÇÃO
        // =========================================================================
        const CARD_CATEGORIES = [
            { name: 'Alimentação & Delivery', color: '#f97316', keywords: ['ifood', 'rappi', 'ze delivery', 'restaurante', 'lanchonete', 'padaria', 'burger', 'pizza', 'acai', 'sorvete', 'cafe', 'bar ', 'churrasc', 'sushi', 'mcdonald', 'bk ', 'subway'] },
            { name: 'Supermercado', color: '#10b981', keywords: ['supermercado', 'mercado', 'atacadao', 'assai', 'carrefour', 'nordestao', 'favorito', 'queiroz', 'rede mais', 'hortifruti', 'acougue', 'panificadora'] },
            { name: 'Transporte', color: '#3b82f6', keywords: ['uber', '99app', '99pop', 'estacionamento', 'pedagio', 'passagem', 'azul', 'gol ', 'latam', 'onibus', 'metro', 'taxi'] },
            { name: 'Combustível', color: '#0ea5e9', keywords: ['posto', 'combustivel', 'gasolina', 'etanol', 'diesel', 'ipiranga', 'shell', 'br '] },
            { name: 'Assinaturas e Apps', color: '#92400e', keywords: ['netflix', 'spotify', 'amazon prime', 'prime video', 'disney', 'hbo', 'max ', 'youtube', 'google', 'apple', 'icloud', 'chatgpt', 'openai', 'microsoft', 'adobe', 'globoplay', 'meli+'] },
            { name: 'Compras & Marketplace', color: '#ec4899', keywords: ['mercadolivre', 'mercado livre', 'mercadopago', 'amazon', 'shopee', 'shein', 'aliexpress', 'magalu', 'magazine', 'americanas', 'casas bahia', 'loja', 'vestuario', 'calcados'] },
            { name: 'Saúde & Farmácia', color: '#14b8a6', keywords: ['farmacia', 'drogaria', 'pague menos', 'drogasil', 'raia', 'extrafarma', 'clinica', 'hospital', 'laboratorio', 'exame', 'dentista', 'medico', 'otica'] },
            { name: 'Contas & Serviços', color: '#eab308', keywords: ['energia', 'cosern', 'agua', 'caern', 'internet', 'vivo', 'claro', 'tim ', 'oi ', 'recarga', 'seguro', 'imposto', 'iof', 'anuidade'] },
            { name: 'Lazer', color: '#1696b3', keywords: ['cinema', 'cinemark', 'moviecom', 'ingresso', 'show', 'teatro', 'parque', 'steam', 'playstation', 'xbox', 'nintendo', 'clube', 'boliche'] },
            { name: 'Cartão de Joana', color: '#be123c', keywords: [] },
            { name: 'Outros', color: '#64748b', keywords: [] }
        ];
        // Ordem usada na detecção automática (prioridade das palavras-chave) — mantém a lógica original
        const CARD_DETECT_ORDER = CARD_CATEGORIES.map(c => c.name);
        // Exibição em ordem alfabética, com "Outros" sempre por último
        CARD_CATEGORIES.sort((a, b) => (a.name === 'Outros') - (b.name === 'Outros') || a.name.localeCompare(b.name, 'pt-BR'));

        let pendingCardImportItems = [];

        function normalizeMerchantKey(desc) {
            return String(desc || '')
                .toLowerCase()
                .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                .replace(/\b\d{1,2}\/\d{1,2}\b/g, '') // remove parcela ex: 02/05
                .replace(/[^a-z0-9\s]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
        }

        // Converte nomes de categorias antigas para a lista atual
        // (não usa CARD_CATEGORIES porque roda no carregamento, antes de a constante existir)
        function migrateCardCategoryName(cat, desc) {
            const valid = ['Alimentação & Delivery', 'Supermercado', 'Transporte', 'Combustível', 'Assinaturas e Apps', 'Compras & Marketplace', 'Saúde & Farmácia', 'Contas & Serviços', 'Lazer', 'Outros'];
            if (cat === 'Lazer & Educação') return 'Lazer';
            if (valid.includes(cat)) return cat;
            if (cat === 'Transporte & Combustível') {
                const norm = normalizeMerchantKey(desc);
                return ['posto', 'combustivel', 'gasolina', 'etanol', 'diesel', 'ipiranga', 'shell', 'br '].some(kw => norm.includes(kw)) ? 'Combustível' : 'Transporte';
            }
            if (cat === 'Assinaturas & Apps') return 'Assinaturas e Apps';
            return 'Outros';
        }

        function migrateCardCategories(st) {
            (st.cardTransactions || []).forEach(t => { t.category = migrateCardCategoryName(t.category, t.description); });
            const rules = st.cardRules || {};
            Object.keys(rules).forEach(k => { rules[k] = migrateCardCategoryName(rules[k], k); });
        }

        function detectCardCategory(desc) {
            const norm = normalizeMerchantKey(desc);
            if (!norm) return 'Outros';
            const rules = appState.cardRules || {};
            if (rules[norm]) return rules[norm];
            if (norm === '99' || /^99 /.test(norm)) return 'Transporte'; // app de corridas 99
            if (/\blanches?\b/.test(norm)) return 'Alimentação & Delivery';
            for (const cat of CARD_DETECT_ORDER.map(n => CARD_CATEGORIES.find(c => c.name === n))) {
                if (cat.keywords.some(kw => norm.includes(kw))) return cat.name;
            }
            return 'Outros';
        }

        function isPaymentOrCreditLine(desc, amount) {
            if (amount < 0) return true;
            const norm = normalizeMerchantKey(desc);
            return norm.includes('pagamento recebido') || norm.includes('pagamento de fatura') || norm.includes('pagamento efetuado') || norm.includes('credito de fatura') || norm.includes('estorno');
        }

        function syncMonthCardTotals() {
            const txs = appState.cardTransactions || [];
            (appState.months || []).forEach(m => {
                const sum = round2(txs.filter(t => t.monthId === m.id).reduce((acc, t) => acc + round2(t.amount || 0), 0));
                m.cartao = sum > 0 ? -Math.abs(sum) : 0;
            });
        }

        let pendingCardImportFileName = '';

        function openMonthCardDetails(monthId) {
            switchTab('cartoes');
            syncCardFilters('month', monthId);
            const importSel = document.getElementById('import-card-month');
            const manualSel = document.getElementById('manual-card-month');
            if (importSel) importSel.value = monthId;
            if (manualSel) manualSel.value = monthId;
            renderCardsTab();
        }

        const cardFilters = { month: [], brand: [], category: [] };
        const CARD_BRANDS = ['Nubank', 'Mercado Pago', 'Cartão de Joana', 'Outros'];
        const BRAND_LOGOS = { 'Nubank': 'icons/logo-nubank.png', 'Mercado Pago': 'icons/logo-mercadopago.png' };
        const brandLogo = name => BRAND_LOGOS[name] ? `<img src="${BRAND_LOGOS[name]}" alt="${esc(name)}" title="${esc(name)}" class="brand-logo">` : esc(name);
        const MS_ALL = { month: 'Todos os Meses', brand: 'Todos os Gastos', category: 'Todas as Categorias' };
        const passes = (type, v) => !cardFilters[type].length || cardFilters[type].includes(v);
        const gastoCategory = g => CARD_CATEGORIES.some(c => c.name === g.category) ? g.category : g.tipo === 'Cartão de Joana' ? g.tipo : detectCardCategory(g.desc);

        function msOptions(type) {
            if (type === 'month') return (appState.months || []).map(m => [m.id, m.label]);
            return (type === 'brand' ? CARD_BRANDS : CARD_CATEGORIES.map(c => c.name)).map(v => [v, v]);
        }

        // Atualiza os menus sem recriá-los, para continuarem abertos enquanto se marca
        function renderMultiFilters() {
            Object.keys(cardFilters).forEach(type => {
                const opts = msOptions(type);
                cardFilters[type] = cardFilters[type].filter(v => opts.some(o => o[0] === v));
                const sel = cardFilters[type];
                const names = opts.filter(o => sel.includes(o[0])).map(o => o[1]);
                const label = !sel.length ? MS_ALL[type] : names.length <= 2 ? names.join(', ') : `${names.length} ${{ month: 'meses', brand: 'tipos', category: 'categorias' }[type]}`;
                ['filter', 'detail'].forEach(p => {
                    const box = document.getElementById(`cards-${p}-${type}`);
                    if (!box) return;
                    const sig = JSON.stringify(opts);
                    if (box.dataset.sig !== sig) {
                        box.dataset.sig = sig;
                        box.innerHTML = `<details><summary></summary><div class="ms-panel">` + opts.map(([v, l]) =>
                            `<label><input type="checkbox" value="${esc(v)}" data-type="${type}" data-on-change="toggleCardFilter('${type}', this.value)"><span>${brandLogo(l)}</span></label>`).join('') + `</div></details>`;
                    }
                    box.querySelector('summary').textContent = label;
                    box.querySelectorAll('input').forEach(i => { i.checked = sel.includes(i.value); });
                });
            });
        }

        document.addEventListener('click', e => {
            document.querySelectorAll('.ms details[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
        });

        function toggleCardFilter(type, value) {
            const s = cardFilters[type];
            cardFilters[type] = s.includes(value) ? s.filter(v => v !== value) : [...s, value];
            renderCardsTab();
        }

        function syncCardFilters(type, value) {
            cardFilters[type] = value === 'ALL' ? [] : [value];
            renderCardsTab();
        }

        function resetCardViewFilters() {
            Object.keys(cardFilters).forEach(k => { cardFilters[k] = []; });
            const searchEl = document.getElementById('cards-search-input');
            if (searchEl) searchEl.value = '';
            renderCardsTab();
            showToast('Filtros limpos — exibindo todos os gastos e competências.', 'info');
        }

        var lastSyncedRefMonthId = null; // var: pode ser lido antes desta linha no carregamento

        function populateCardSelectors() {
            const months = appState.months || [];
            const refMonthId = appState.referenceDate ? appState.referenceDate.slice(0, 7) : (months[0] ? months[0].id : '');

            // O "Mês da Fatura" acompanha o mês da Data Ref.: sempre que a Data Ref. muda de mês, o seletor é atualizado
            const refChanged = lastSyncedRefMonthId !== refMonthId;
            ['import-card-month', 'manual-card-month'].forEach(selId => {
                const sel = document.getElementById(selId);
                if (!sel) return;
                const prev = sel.value;
                sel.innerHTML = months.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
                if (!refChanged && prev && months.some(m => m.id === prev)) sel.value = prev;
                else if (months.some(m => m.id === refMonthId)) sel.value = refMonthId;
                else if (prev && months.some(m => m.id === prev)) sel.value = prev;
            });
            lastSyncedRefMonthId = refMonthId;
            const gd = document.getElementById('gasto-date');
            if (gd && !gd.value) gd.value = appState.referenceDate || getTodayISO();

            const manualCat = document.getElementById('manual-card-category');
            if (manualCat && !manualCat.options.length) {
                manualCat.innerHTML = CARD_CATEGORIES.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
            }

            const gc = document.getElementById('gasto-category');
            if (gc && !gc.options.length) gc.innerHTML = '<option value="" disabled selected hidden>Categoria</option>' + CARD_CATEGORIES.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
            renderMultiFilters();
        }

        function parseFlexibleDate(raw) {
            const s = String(raw || '').trim();
            if (!s) return '';
            let m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
            if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
            m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
            if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
            m = s.match(/^(\d{4})(\d{2})(\d{2})/);
            if (m) return `${m[1]}-${m[2]}-${m[3]}`;
            return '';
        }

        function parseFlexibleAmount(raw) {
            if (typeof raw === 'number') return round2(raw);
            let s = String(raw || '').replace(/R\$|\s/g, '').trim();
            if (!s) return NaN;
            if (s.includes(',') && s.includes('.')) {
                if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
                else s = s.replace(/,/g, '');
            } else if (s.includes(',')) {
                s = s.replace(',', '.');
            }
            const v = parseFloat(s);
            return isNaN(v) ? NaN : round2(v);
        }

        function parseOFXStatement(text) {
            const items = [];
            const blocks = text.split(/<STMTTRN>/i).slice(1);
            blocks.forEach(b => {
                const getTag = (tag) => {
                    const m = b.match(new RegExp(`<${tag}>([^<\r\n]+)`, 'i'));
                    return m ? m[1].trim() : '';
                };
                const dt = parseFlexibleDate(getTag('DTPOSTED'));
                const amtRaw = parseFlexibleAmount(getTag('TRNAMT'));
                const memo = getTag('MEMO') || getTag('NAME') || 'Compra no cartão';
                if (!isNaN(amtRaw) && amtRaw !== 0) {
                    const amount = round2(-amtRaw);
                    items.push({ date: dt, description: memo, amount });
                }
            });
            return items;
        }

        function parseRowsToTransactions(rows) {
            if (!Array.isArray(rows) || rows.length === 0) return [];
            let headerIdx = -1;
            let colDate = -1, colDesc = -1, colAmount = -1, colCat = -1, colType = -1;

            for (let i = 0; i < Math.min(rows.length, 15); i++) {
                const r = rows[i].map(c => String(c || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim());
                const dIdx = r.findIndex(c => c === 'date' || c === 'data' || c.includes('data da compra') || c.includes('data lancamento'));
                const tIdx = r.findIndex(c => c === 'title' || c === 'descricao' || c === 'estabelecimento' || c === 'historico' || c === 'lancamento' || c === 'description');
                // aceita "valor", "valor (r$)", "valor (brl)", "valor em r$" etc. (Mercado Pago usa "valor (BRL)")
                const aIdx = r.findIndex(c => c === 'amount' || c === 'valor' || /^valor\b/.test(c));
                if (tIdx !== -1 && aIdx !== -1) {
                    headerIdx = i;
                    colDate = dIdx;
                    colDesc = tIdx;
                    colAmount = aIdx;
                    colCat = r.findIndex(c => c === 'category' || c === 'categoria');
                    colType = r.findIndex(c => c === 'tipo' || c === 'type');
                    break;
                }
            }

            const items = [];
            if (headerIdx !== -1) {
                for (let i = headerIdx + 1; i < rows.length; i++) {
                    const r = rows[i];
                    if (!r || r.length === 0) continue;
                    let desc = String(r[colDesc] || '').trim();
                    let amount = parseFlexibleAmount(r[colAmount]);
                    if (!desc || isNaN(amount) || amount === 0) continue;
                    if (colType !== -1) {
                        const tipoRaw = String(r[colType] || '').trim();
                        const tipo = tipoRaw.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
                        // Pagamentos, estornos e devoluções entram como crédito (negativo)
                        if (/pagamento|estorno|devolucao|reembolso|cashback/.test(tipo)) amount = -Math.abs(amount);
                        // Mostra o tipo na descrição quando não for compra comum (ex.: Transferência)
                        if (tipoRaw && tipo !== 'compra') desc = `${desc} (${tipoRaw})`;
                    }
                    const date = colDate !== -1 ? parseFlexibleDate(r[colDate]) : '';
                    const fileCat = colCat !== -1 ? String(r[colCat] || '').trim() : '';
                    items.push({ date, description: desc, amount, fileCat });
                }
            } else {
                rows.forEach(r => {
                    if (!Array.isArray(r) || r.length < 2) return;
                    let date = '', desc = '', amount = NaN;
                    r.forEach(cell => {
                        const s = String(cell || '').trim();
                        if (!s) return;
                        if (!date && parseFlexibleDate(s)) date = parseFlexibleDate(s);
                        else if (isNaN(amount) && /^[-+]?R?\$?\s*\d[\d.,]*$/.test(s)) amount = parseFlexibleAmount(s);
                        else if (s.length > desc.length) desc = s;
                    });
                    if (desc && !isNaN(amount) && amount !== 0) items.push({ date, description: desc, amount });
                });
            }
            return items;
        }

        function handleCardStatementUpload(event) {
            const file = event.target.files[0];
            if (!file) return;
            pendingCardImportFileName = file.name;
            const ext = file.name.split('.').pop().toLowerCase();
            const cardBrand = document.getElementById('import-card-brand').value;

            const processParsed = (rawItems) => {
                if (!rawItems || rawItems.length === 0) {
                    showToast('Não foi possível identificar lançamentos neste arquivo. Verifique se é CSV, OFX ou XLSX de fatura.', 'error');
                    return;
                }
                pendingCardImportItems = rawItems.map((it, idx) => {
                    const isCredit = isPaymentOrCreditLine(it.description, it.amount);
                    return {
                        tempId: idx,
                        selected: !isCredit,
                        isCredit,
                        date: it.date || '',
                        description: it.description,
                        category: detectCardCategory(it.description),
                        amount: it.amount
                    };
                });
                document.getElementById('import-preview-title').textContent = `Arquivo: ${file.name} (${cardBrand})`;
                document.getElementById('import-preview-summary').textContent = `${pendingCardImportItems.length} linhas identificadas — edite valores, datas, descrições ou categorias antes de confirmar`;
                const targetInp = document.getElementById('import-target-invoice-total');
                if (targetInp) targetInp.value = '';
                document.getElementById('card-import-preview-box').classList.remove('hidden');
                recalcImportPreview();
            };

            if (ext === 'ofx' || ext === 'qfx') {
                const reader = new FileReader();
                reader.onload = (e) => processParsed(parseOFXStatement(e.target.result));
                reader.readAsText(file, 'ISO-8859-1');
            } else if (ext === 'xlsx' || ext === 'xls') {
                if (typeof XLSX === 'undefined') { showToast('Biblioteca XLSX indisponível.', 'error'); return; }
                const reader = new FileReader();
                reader.onload = (e) => {
                    const wb = XLSX.read(e.target.result, { type: 'array' });
                    const ws = wb.Sheets[wb.SheetNames[0]];
                    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false });
                    processParsed(parseRowsToTransactions(rows));
                };
                reader.readAsArrayBuffer(file);
            } else {
                const reader = new FileReader();
                reader.onload = (e) => {
                    const text = e.target.result;
                    const firstLine = (text.split(/\r?\n/)[0] || '');
                    const sep = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';
                    const rows = text.split(/\r?\n/).filter(Boolean).map(line => {
                        const out = [];
                        let cur = '', inQ = false;
                        for (let i = 0; i < line.length; i++) {
                            const ch = line[i];
                            if (ch === '"') { inQ = !inQ; }
                            else if (ch === sep && !inQ) { out.push(cur.trim()); cur = ''; }
                            else cur += ch;
                        }
                        out.push(cur.trim());
                        return out;
                    });
                    processParsed(parseRowsToTransactions(rows));
                };
                reader.readAsText(file, 'UTF-8');
            }
            event.target.value = '';
        }

        function getImportSelectedTotal() {
            const skipCredits = document.getElementById('import-skip-payments')?.checked;
            return round2(pendingCardImportItems.reduce((acc, item) => {
                const effectiveSelected = item.selected && !(skipCredits && item.isCredit);
                return effectiveSelected ? acc + round2(item.amount || 0) : acc;
            }, 0));
        }

        function recalcImportPreview() {
            const skipCredits = document.getElementById('import-skip-payments')?.checked;
            const tbody = document.getElementById('card-import-preview-body');
            if (!tbody) return;

            tbody.innerHTML = pendingCardImportItems.map((item, idx) => {
                const effectiveSelected = item.selected && !(skipCredits && item.isCredit);
                return `
                    <tr class="${effectiveSelected ? '' : 'opacity-45'} hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td class="py-1.5 px-2 text-center">
                            <input type="checkbox" ${effectiveSelected ? 'checked' : ''} data-on-change="toggleImportRow(${idx}, this.checked)">
                        </td>
                        <td class="py-1.5 px-1.5 whitespace-nowrap">
                            <input type="date" value="${esc(item.date || '')}" data-on-change="updateImportRowField(${idx}, 'date', this.value)" class="w-[104px] px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent focus:border-purple-500 focus:outline-none text-xs text-slate-600 dark:text-slate-300">
                        </td>
                        <td class="py-1.5 px-1.5">
                            <input type="text" value="${esc(item.description)}" data-on-change="updateImportRowField(${idx}, 'description', this.value)" class="w-full min-w-[140px] px-1.5 py-0.5 rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent focus:border-purple-500 focus:outline-none font-medium text-slate-800 dark:text-slate-200 text-xs">
                        </td>
                        <td class="py-1.5 px-1.5">
                            <select data-on-change="changeImportRowCategory(${idx}, this.value)" class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
                                ${CARD_CATEGORIES.map(c => `<option value="${esc(c.name)}" ${c.name === item.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                            </select>
                        </td>
                        <td class="py-1.5 px-1.5 text-right whitespace-nowrap">
                            <input type="text" inputmode="decimal" autocomplete="off" data-money="signed" data-money-ref="card" value="${fmtIn(item.amount)}" data-on-change="updateImportRowAmount(${idx}, this.value)" class="w-24 text-right tabular-nums font-semibold px-2 py-0.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 focus:border-purple-500 focus:outline-none text-xs ${item.amount < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">
                        </td>
                    </tr>
                `;
            }).join('');

            const totalSel = getImportSelectedTotal();
            document.getElementById('import-selected-total').textContent = `Total selecionado a somar na fatura: ${formatBRL(totalSel)}`;
            updateImportTargetDiff();
        }

        function updateImportRowField(idx, field, val) {
            const item = pendingCardImportItems[idx];
            if (!item) return;
            item[field] = field === 'description' ? String(val || '').trim() : val;
            if (field === 'description' && item.description) {
                item.category = detectCardCategory(item.description);
                recalcImportPreview();
            }
        }

        function updateImportRowAmount(idx, rawVal) {
            const item = pendingCardImportItems[idx];
            if (!item) return;
            const parsed = round2(num(rawVal) || 0);
            item.amount = parsed;
            if (parsed > 0) item.isCredit = false;
            recalcImportPreview();
        }

        function addImportPreviewRow() {
            const monthId = document.getElementById('import-card-month')?.value || (appState.referenceDate || getTodayISO()).slice(0, 7);
            pendingCardImportItems.push({
                tempId: Date.now(),
                selected: true,
                isCredit: false,
                date: `${monthId}-01`,
                description: 'Ajuste / Lançamento manual',
                category: 'Outros',
                amount: 0
            });
            recalcImportPreview();
        }

        function updateImportTargetDiff() {
            const inp = document.getElementById('import-target-invoice-total');
            const badge = document.getElementById('import-target-diff-badge');
            const btn = document.getElementById('btn-apply-import-diff');
            if (!inp || !badge || !btn) return;
            const raw = inp.value.trim();
            if (!raw || isNaN(num(raw))) {
                badge.textContent = '';
                btn.classList.add('hidden');
                return;
            }
            const target = round2(num(raw));
            const current = getImportSelectedTotal();
            const diff = Money.sub(target, current);
            if (Math.abs(diff) < 0.005) {
                badge.textContent = '✓ Bateu exato com a fatura!';
                badge.className = 'font-bold text-emerald-600 dark:text-emerald-400';
                btn.classList.add('hidden');
            } else {
                badge.textContent = `Diferença: ${diff >= 0 ? '+' : ''}${formatBRL(diff)}`;
                badge.className = 'font-bold text-amber-600 dark:text-amber-400';
                btn.classList.remove('hidden');
            }
        }

        function applyImportTargetDiffLine() {
            const inp = document.getElementById('import-target-invoice-total');
            if (!inp || !inp.value.trim() || isNaN(num(inp.value))) return;
            const target = round2(num(inp.value));
            const current = getImportSelectedTotal();
            const diff = Money.sub(target, current);
            if (Math.abs(diff) < 0.005) return;
            const monthId = document.getElementById('import-card-month')?.value || (appState.referenceDate || getTodayISO()).slice(0, 7);
            pendingCardImportItems.push({
                tempId: Date.now(),
                selected: true,
                isCredit: false,
                date: `${monthId}-01`,
                description: 'Ajuste diferença de fatura (IOF / encargos / centavos)',
                category: 'Contas & Serviços',
                amount: diff
            });
            recalcImportPreview();
            showToast(`Linha de ajuste (${formatBRL(diff)}) adicionada para bater o total da fatura!`, 'info');
        }

        function toggleImportRow(idx, checked) {
            if (!pendingCardImportItems[idx]) return;
            pendingCardImportItems[idx].selected = checked;
            if (checked) pendingCardImportItems[idx].isCredit = false;
            recalcImportPreview();
        }

        function toggleAllImportPreview(checked) {
            const skipCredits = document.getElementById('import-skip-payments')?.checked;
            pendingCardImportItems.forEach(it => {
                if (skipCredits && it.isCredit) it.selected = false;
                else it.selected = checked;
            });
            recalcImportPreview();
        }

        function changeImportRowCategory(idx, cat) {
            const item = pendingCardImportItems[idx];
            if (!item) return;
            item.category = cat;
            const key = normalizeMerchantKey(item.description);
            if (key) {
                appState.cardRules = appState.cardRules || {};
                appState.cardRules[key] = cat;
            }
        }

        function cancelCardImportPreview() {
            pendingCardImportItems = [];
            pendingCardImportFileName = '';
            document.getElementById('card-import-preview-box').classList.add('hidden');
        }

        function confirmCardImport() {
            const skipCredits = document.getElementById('import-skip-payments')?.checked;
            const chosen = pendingCardImportItems.filter(it => it.selected && !(skipCredits && it.isCredit) && it.amount !== 0);
            if (chosen.length === 0) {
                showToast('Selecione ao menos um lançamento válido para importar.', 'error');
                return;
            }
            const cardBrand = document.getElementById('import-card-brand').value;
            const monthId = document.getElementById('import-card-month').value;
            const monthObj = appState.months.find(m => m.id === monthId);
            if (!monthObj) { showToast('Selecione um mês válido.', 'error'); return; }

            pushUndoSnapshot();
            appState.cardTransactions = appState.cardTransactions || [];
            appState.cardImportBatches = appState.cardImportBatches || [];
            appState.cardRules = appState.cardRules || {};

            const batchId = `batch-${Date.now()}`;
            const fileName = pendingCardImportFileName || `Fatura_${cardBrand}_${monthObj.label}`;

            let addedSum = 0;
            chosen.forEach((it, i) => {
                const key = normalizeMerchantKey(it.description);
                if (key) appState.cardRules[key] = it.category;
                appState.cardTransactions.unshift({
                    id: `ctx-${Date.now()}-${i}`,
                    batchId,
                    monthId,
                    card: cardBrand,
                    date: it.date || `${monthId}-01`,
                    description: it.description,
                    category: it.category,
                    amount: round2(it.amount)
                });
                addedSum = Money.add(addedSum, it.amount);
            });

            appState.cardImportBatches.unshift({
                id: batchId,
                fileName,
                card: cardBrand,
                monthId,
                importedAt: getTodayISO(),
                itemCount: chosen.length,
                totalAmount: addedSum
            });

            syncMonthCardTotals();
            logChange(`Fatura ${cardBrand} (${fileName}) importada em ${monthObj.label}: ${chosen.length} itens (${formatBRL(addedSum)})`);
            cancelCardImportPreview();
            saveState();
            renderAll();
            showToast(`${chosen.length} compras do ${cardBrand} (${formatBRL(addedSum)}) somadas em ${monthObj.label}!`);
        }

        function deleteImportedCardBatch(batchId) {
            const txs = (appState.cardTransactions || []).filter(t => t.batchId === batchId);
            const batch = (appState.cardImportBatches || []).find(b => b.id === batchId);
            const label = batch ? batch.fileName : 'esta fatura';
            openConfirmModal(
                'Excluir Arquivo / Fatura Importada',
                `Deseja excluir o arquivo "${label}" e remover seus ${txs.length} lançamento(s)? O valor da coluna Cartão (−) no Controle Mensal será recalculado automaticamente.`,
                () => {
                    pushUndoSnapshot();
                    appState.cardTransactions = (appState.cardTransactions || []).filter(t => t.batchId !== batchId);
                    appState.cardImportBatches = (appState.cardImportBatches || []).filter(b => b.id !== batchId);
                    syncMonthCardTotals();
                    logChange(`Arquivo de fatura excluído: ${label} (${txs.length} itens removidos)`);
                    saveState();
                    renderAll();
                    showToast(`Arquivo "${label}" e seus lançamentos foram excluídos.`, 'info');
                }
            );
        }

        function deleteAllImportedStatements() {
            const txs = (appState.cardTransactions || []).filter(t => t.batchId);
            const batchIds = new Set([
                ...(appState.cardImportBatches || []).map(b => b.id),
                ...txs.map(t => t.batchId)
            ]);
            if (batchIds.size === 0 && txs.length === 0) {
                showToast('Não há extrato importado para apagar.', 'info');
                return;
            }
            const total = round2(txs.reduce((acc, t) => acc + round2(t.amount || 0), 0));
            openConfirmModal(
                'Apagar Extrato Completo',
                `Isto vai apagar TODOS os ${batchIds.size} arquivo(s) de extrato/fatura importados e seus ${txs.length} lançamento(s) (${formatBRL(total)}). Lançamentos avulsos digitados manualmente serão mantidos. A coluna Cartão (−) do Controle Mensal será recalculada. Você pode desfazer pelo botão Desfazer.`,
                () => {
                    pushUndoSnapshot();
                    appState.cardTransactions = (appState.cardTransactions || []).filter(t => !t.batchId);
                    appState.cardImportBatches = [];
                    cancelCardImportPreview();
                    const fileInp = document.getElementById('card-statement-file');
                    if (fileInp) fileInp.value = '';
                    syncMonthCardTotals();
                    logChange(`Extrato completo apagado: ${batchIds.size} arquivo(s), ${txs.length} lançamento(s) (${formatBRL(total)})`);
                    saveState();
                    renderAll();
                    showToast(`Extrato completo apagado: ${txs.length} lançamento(s) removidos.`, 'info');
                }
            );
        }

        function renderImportedBatchesList() {
            const listEl = document.getElementById('imported-batches-list');
            const countEl = document.getElementById('imported-batches-count');
            if (!listEl || !countEl) return;

            const monthMap = new Map((appState.months || []).map(m => [m.id, m.label]));
            const txs = appState.cardTransactions || [];
            const batchesMap = new Map();

            (appState.cardImportBatches || []).forEach(b => {
                batchesMap.set(b.id, { ...b, activeCount: 0, activeTotal: 0 });
            });

            txs.forEach(t => {
                if (!t.batchId) return;
                if (!batchesMap.has(t.batchId)) {
                    batchesMap.set(t.batchId, {
                        id: t.batchId,
                        fileName: `Fatura_${t.card}_${monthMap.get(t.monthId) || t.monthId}`,
                        card: t.card,
                        monthId: t.monthId,
                        importedAt: t.date || '',
                        activeCount: 0,
                        activeTotal: 0
                    });
                }
                const entry = batchesMap.get(t.batchId);
                entry.activeCount += 1;
                entry.activeTotal = Money.add(entry.activeTotal, round2(t.amount || 0));
            });

            const batches = [...batchesMap.values()].filter(b => b.activeCount > 0);
            countEl.textContent = `${batches.length} arquivo(s)`;
            const delAllBtn = document.getElementById('btn-delete-all-statements');
            if (delAllBtn) delAllBtn.classList.toggle('hidden', batches.length === 0);

            if (batches.length === 0) {
                listEl.innerHTML = `<div class="text-xs text-slate-400 italic py-1.5">Nenhuma fatura importada via arquivo ainda.</div>`;
                return;
            }

            listEl.innerHTML = batches.map(b => {
                return `
                    <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70">
                        <div class="flex items-center gap-2 min-w-0">
                            <i class="ph-bold ph-file-text text-slate-500 dark:text-slate-400 text-sm shrink-0"></i>
                            <div class="min-w-0">
                                <div class="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                                    ${brandLogo(b.card)}
                                    <span>Competência: <strong>${esc(monthMap.get(b.monthId) || b.monthId)}</strong></span>
                                    <span>• ${b.activeCount} item(ns)</span>
                                </div>
                            </div>
                        </div>
                        <div class="flex items-center gap-2.5 shrink-0">
                            <span class="tabular-nums font-semibold text-rose-600 dark:text-rose-400 money-val">${formatBRL(b.activeTotal)}</span>
                            <button type="button" data-on-click="deleteImportedCardBatch('${esc(b.id)}')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition" title="Excluir este arquivo e todos os seus lançamentos">
                                <i class="ph-bold ph-trash"></i><span>Excluir Arquivo</span>
                            </button>
                        </div>
                    </div>
                `;
            }).join('');
        }

        // ===== Lançamento de Gastos (data futura + parcelamento) =====
        // Cada parcela vira um lançamento datado (entries, campo "despesas"), então
        // aparece automaticamente em Despesas no Controle Mensal do mês de sua data.
        const GASTO_TIPOS = ['Cartão de Joana', 'Outros'];

        function addMonthsClamped(iso, k) {
            const [y, m, d] = iso.split('-').map(Number);
            const total = (m - 1) + k;
            const ny = y + Math.floor(total / 12);
            const nm = ((total % 12) + 12) % 12;
            const last = new Date(ny, nm + 1, 0).getDate();
            return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
        }

        function splitInstallments(total, n) {
            const cents = Math.round(total * 100);
            const base = Math.floor(cents / n);
            const arr = Array(n).fill(base);
            arr[n - 1] += cents - base * n; // sobra de centavos na última parcela
            return arr.map(c => c / 100);
        }

        function updateGastoHint() {
            const hint = document.getElementById('gasto-hint');
            if (!hint) return;
            const total = parseCurrencyBR(document.getElementById('gasto-amount').value) || 0;
            const n = Math.max(1, Math.min(120, parseInt(document.getElementById('gasto-parcelas').value, 10) || 1));
            if (n === 1) { hint.textContent = total > 0 ? `1x de ${formatBRL(total)} — à vista` : '1x — à vista'; return; }
            const parts = splitInstallments(total, n);
            hint.textContent = total > 0 ? `${n}x de ${formatBRL(parts[0])} (uma por mês, a partir da data)` : `${n}x — uma parcela por mês`;
        }

        function addGasto(e) {
            e.preventDefault();
            const date = document.getElementById('gasto-date').value;
            // A categoria define o tipo (usado pelo filtro de gastos)
            const tipo = document.getElementById('gasto-category').value === 'Cartão de Joana' ? 'Cartão de Joana' : 'Outros';
            const desc = document.getElementById('gasto-desc').value.trim() || 'Sem descrição';
            const total = parseCurrencyBR(document.getElementById('gasto-amount').value);
            const n = parseInt(document.getElementById('gasto-parcelas').value, 10) || 1;

            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { showToast('Informe a data do gasto.', 'error'); return; }
            if (!GASTO_TIPOS.includes(tipo)) { showToast('Tipo de despesa inválido.', 'error'); return; }
            if (!(total > 0)) { showToast('Informe um valor maior que zero.', 'error'); return; }
            if (n < 1 || n > 120) { showToast('Número de parcelas deve ser entre 1 e 120.', 'error'); return; }

            pushUndoSnapshot();
            const catEl = document.getElementById('gasto-category');
            const category = catEl.value || suggestCategory(desc);
            delete catEl.dataset.manual;
            catEl.value = '';
            appState.entries = appState.entries || [];
            const group = 'gasto-' + Date.now();
            const parts = splitInstallments(total, n);
            parts.forEach((val, k) => {
                const d = addMonthsClamped(date, k);
                ensureMonthExists(d.slice(0, 7));
                appState.entries.push({
                    id: `${group}-${k + 1}`,
                    date: d,
                    field: 'despesas',
                    amount: -Math.abs(val),
                    note: `${desc}${n > 1 ? ` (${k + 1}/${n})` : ''} · ${tipo}`,
                    kind: 'gasto', desc, tipo, category, group, parcela: k + 1, total: n
                });
            });

            logChange(`Gasto (${tipo}): ${desc} — ${formatBRL(total)}${n > 1 ? ` em ${n}x` : ''} a partir de ${formatDateBR(date)}`);
            document.getElementById('gasto-desc').value = '';
            const amt = document.getElementById('gasto-amount'); amt.value = '';
            document.getElementById('gasto-parcelas').value = 1;
            updateGastoHint();
            saveState();
            renderAll();
            showToast(n > 1 ? `Gasto parcelado em ${n}x lançado em Despesas.` : `Gasto de ${formatBRL(total)} lançado em Despesas.`);
        }

        function deleteGastoEntry(id, wholeGroup) {
            const en = (appState.entries || []).find(x => x.id === id);
            if (!en || en.kind !== 'gasto') return;
            const targets = wholeGroup ? appState.entries.filter(x => x.group && x.group === en.group) : [en];
            const sum = round2(targets.reduce((a, x) => a + Math.abs(x.amount), 0));
            const msg = wholeGroup
                ? `Excluir TODAS as ${targets.length} parcelas de "${en.desc}" (${formatBRL(sum)})?`
                : `Excluir ${en.total > 1 ? `a parcela ${en.parcela}/${en.total}` : 'o gasto'} "${en.desc}" (${formatBRL(sum)})?`;
            openConfirmModal('Excluir gasto', msg, () => {
                pushUndoSnapshot();
                const ids = new Set(targets.map(x => x.id));
                appState.entries = appState.entries.filter(x => !ids.has(x.id));
                logChange(`Gasto excluído (${en.tipo}): ${en.desc} — ${formatBRL(sum)}`);
                saveState();
                renderAll();
                showToast('Gasto excluído.', 'info');
            });
        }

        function updateGastoCategory(id, newCat) {
            const en = (appState.entries || []).find(x => x.id === id && x.kind === 'gasto');
            if (!en) return;
            pushUndoSnapshot();
            appState.entries.forEach(x => { if (x === en || (en.group && x.group === en.group)) { x.category = newCat; x.tipo = newCat === 'Cartão de Joana' ? newCat : 'Outros'; } });
            const key = newCat !== 'Cartão de Joana' && en.desc !== 'Sem descrição' && normalizeMerchantKey(en.desc);
            if (key) { appState.cardRules = appState.cardRules || {}; appState.cardRules[key] = newCat; }
            logChange(`Categoria do gasto (${en.desc}): ${newCat}`);
            saveState();
            renderAll();
            showToast(`Categoria atualizada para "${newCat}".`, 'info');
        }

        function getFilteredGastos() {
            const search = (document.getElementById('cards-search-input')?.value || '').trim().toLowerCase();
            return (appState.entries || []).filter(en => {
                if (en.kind !== 'gasto') return false;
                if (!passes('month', en.date.slice(0, 7)) || !passes('brand', en.tipo) || !passes('category', gastoCategory(en))) return false;
                if (search && !String(en.desc || '').toLowerCase().includes(search)) return false;
                return true;
            }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1)));
        }

        function updateCardTransactionAmount(id, rawVal) {
            const tx = (appState.cardTransactions || []).find(t => t.id === id);
            if (!tx) return;
            const parsed = round2(num(rawVal) || 0);
            if (parsed === tx.amount) return;
            pushUndoSnapshot();
            logChange(`Valor compra cartão (${tx.description}): ${formatBRL(tx.amount)} → ${formatBRL(parsed)}`);
            tx.amount = parsed;
            syncMonthCardTotals();
            saveState();
            renderAll();
            showToast('Valor atualizado e total do mês recalculado.', 'info');
        }

        function updateCardTransactionCategory(id, newCat) {
            const tx = (appState.cardTransactions || []).find(t => t.id === id);
            if (!tx) return;
            pushUndoSnapshot();
            tx.category = newCat;
            const key = normalizeMerchantKey(tx.description);
            if (key) { appState.cardRules = appState.cardRules || {}; appState.cardRules[key] = newCat; }
            saveState();
            renderAll();
            showToast(`Categoria atualizada para "${newCat}".`, 'info');
        }

        function deleteCardTransaction(id) {
            const tx = (appState.cardTransactions || []).find(t => t.id === id);
            if (!tx) return;
            pushUndoSnapshot();
            appState.cardTransactions = appState.cardTransactions.filter(t => t.id !== id);
            syncMonthCardTotals();
            logChange(`Lançamento de cartão removido: ${tx.description} (${formatBRL(tx.amount)})`);
            saveState();
            renderAll();
            showToast('Lançamento removido e saldo do cartão atualizado.', 'info');
        }

        function getFilteredCardTransactions() {
                        const search = (document.getElementById('cards-search-input')?.value || '').trim().toLowerCase();

            return (appState.cardTransactions || []).filter(t => {
                if (!passes('month', t.monthId) || !passes('brand', t.card) || !passes('category', t.category)) return false;
                if (search && !String(t.description || '').toLowerCase().includes(search)) return false;
                return true;
            });
        }

        function renderCardsTab() {
            populateCardSelectors();
            renderImportedBatchesList();
            const list = getFilteredCardTransactions();
            const gastos = getFilteredGastos();

            let total = 0, nuTotal = 0, nuCount = 0, mpTotal = 0, mpCount = 0;
            const byCat = new Map();
            gastos.forEach(g => {
                const amt = round2(Math.abs(g.amount));
                total = Money.add(total, amt);
                const key = gastoCategory(g);
                byCat.set(key, Money.add((byCat.get(key) || 0), amt));
            });

            list.forEach(t => {
                const amt = round2(t.amount || 0);
                total = Money.add(total, amt);
                if (t.card === 'Nubank') { nuTotal = Money.add(nuTotal, amt); nuCount++; }
                else if (t.card === 'Mercado Pago') { mpTotal = Money.add(mpTotal, amt); mpCount++; }
                byCat.set(t.category, Money.add((byCat.get(t.category) || 0), amt));
            });

            document.getElementById('cards-kpi-total').textContent = formatBRL(total);
            document.getElementById('cards-kpi-total-sub').textContent = `${list.length + gastos.length} lançamento(s)`;
            document.getElementById('cards-kpi-nubank').textContent = formatBRL(nuTotal);
            document.getElementById('cards-kpi-nubank-sub').textContent = `${nuCount} compra(s)`;
            document.getElementById('cards-kpi-mp').textContent = formatBRL(mpTotal);
            document.getElementById('cards-kpi-mp-sub').textContent = `${mpCount} compra(s)`;

            // Todas as categorias ficam na tela, mesmo zeradas (com filtro, as marcadas)
            const shownCats = cardFilters.category.length ? cardFilters.category : CARD_CATEGORIES.map(c => c.name);
            const sortedCats = [...new Set([...shownCats, ...byCat.keys()])].map(n => [n, byCat.get(n) || 0]).sort((a, b) => b[1] - a[1]);
            if (sortedCats.length > 0 && total > 0) {
                const [topName, topVal] = sortedCats[0];
                const pct = ((topVal / total) * 100).toFixed(1).replace('.', ',');
                document.getElementById('cards-kpi-top-cat').textContent = topName;
                document.getElementById('cards-kpi-top-cat-sub').textContent = `${formatBRL(topVal)} (${pct}%)`;
            } else {
                document.getElementById('cards-kpi-top-cat').textContent = '—';
                document.getElementById('cards-kpi-top-cat-sub').textContent = 'R$ 0,00 (0%)';
            }

            const breakdownEl = document.getElementById('cards-category-breakdown');
            if (sortedCats.length === 0) {
                breakdownEl.innerHTML = `<div class="text-xs text-slate-400 italic py-4">Nenhum gasto de cartão encontrado para o filtro selecionado.</div>`;
            } else {
                breakdownEl.innerHTML = sortedCats.map(([catName, val]) => {
                    const catMeta = CARD_CATEGORIES.find(c => c.name === catName) || { color: '#64748b' };
                    const pct = total > 0 ? Math.max(0, (val / total) * 100) : 0;
                    return `
                        <div class="space-y-1">
                            <div class="flex items-center justify-between text-xs">
                                <div class="flex items-center gap-2">
                                    <span class="w-2.5 h-2.5 rounded-full inline-block" style="background:${catMeta.color}"></span>
                                    <span class="font-semibold text-slate-800 dark:text-slate-200">${esc(catName)}</span>
                                </div>
                                <div class="flex items-center gap-2 tabular-nums">
                                    <span class="text-xs text-slate-400">${pct.toFixed(1).replace('.', ',')}%</span>
                                    <span class="font-semibold text-slate-900 dark:text-white money-val">${formatBRL(val)}</span>
                                </div>
                            </div>
                            <div class="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                <div class="h-full rounded-full transition-all duration-300" style="width:${pct.toFixed(1)}%; background:${catMeta.color}"></div>
                            </div>
                        </div>
                    `;
                }).join('');
            }

            const countBadge = document.getElementById('cards-list-count-badge');
            if (countBadge) countBadge.textContent = `${list.length + gastos.length} itens`;
            const tbody = document.getElementById('cards-transactions-body');
            if (list.length === 0 && gastos.length === 0) {
                tbody.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-slate-400 italic">Nenhum lançamento registrado neste filtro. Importe uma fatura ou lance um gasto acima.</td></tr>`;
            } else {
                const monthMap = new Map((appState.months || []).map(m => [m.id, m.label]));
                const gastoRows = gastos.map(g => {
                    const fut = g.date > (appState.referenceDate || '');
                    const parcLabel = g.total > 1 ? `Parcela ${g.parcela}/${g.total}` : 'À vista';
                    return `
                        <tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                            <td class="py-2 px-3 font-semibold whitespace-nowrap text-slate-600 dark:text-slate-300">${esc(monthMap.get(g.date.slice(0, 7)) || g.date.slice(0, 7))}</td>
                            <td class="py-2 px-2 whitespace-nowrap"><span class="text-xs font-medium text-slate-600 dark:text-slate-300">Lançamento</span></td>
                            <td class="py-2 px-2 whitespace-nowrap text-slate-500">${formatDateBR(g.date)}${fut ? ' <span class="text-xs text-slate-500 dark:text-slate-400">Futuro</span>' : ''}</td>
                            <td class="py-2 px-3 font-medium text-slate-900 dark:text-white">${esc(g.desc)} <span class="text-xs text-slate-500">${esc(parcLabel)}</span></td>
                            <td class="py-2 px-2">
                                <select data-id="${esc(g.id)}" data-on-change="updateGastoCategory(this.dataset.id, this.value)" class="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
                                    ${CARD_CATEGORIES.map(c => `<option value="${esc(c.name)}" ${c.name === gastoCategory(g) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                                </select>
                            </td>
                            <td class="py-2 px-3 text-right whitespace-nowrap tabular-nums font-semibold text-rose-600 dark:text-rose-400 money-val">${formatBRL(Math.abs(g.amount))}</td>
                            <td class="py-2 px-2 text-center whitespace-nowrap">
                                <button type="button" data-id="${esc(g.id)}" data-on-click="deleteGastoEntry(this.dataset.id, false)" class="p-1 text-slate-400 hover:text-rose-500 transition" title="${g.total > 1 ? 'Excluir esta parcela' : 'Excluir gasto'}"><i class="ph-bold ph-trash"></i></button>
                                ${g.total > 1 ? `<button type="button" data-id="${esc(g.id)}" data-on-click="deleteGastoEntry(this.dataset.id, true)" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Excluir todas as parcelas"><i class="ph-bold ph-stack"></i></button>` : ''}
                            </td>
                        </tr>`;
                }).join('');
                tbody.innerHTML = gastoRows + list.map(t => {
                    const isNu = t.card === 'Nubank';
                    const cardBadge = isNu
                        ? 'text-slate-900 dark:text-slate-100 border border-slate-200'
                        : 'text-slate-900 dark:text-slate-100 border border-slate-200';
                    return `
                        <tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                            <td class="py-2 px-3 font-semibold whitespace-nowrap text-slate-600 dark:text-slate-300">${esc(monthMap.get(t.monthId) || t.monthId)}</td>
                            <td class="py-2 px-2 whitespace-nowrap">${brandLogo(t.card)}</td>
                            <td class="py-2 px-2 whitespace-nowrap text-slate-500">${t.date ? formatDateBR(t.date) : '—'}</td>
                            <td class="py-2 px-3 font-medium text-slate-900 dark:text-white">${esc(t.description)}</td>
                            <td class="py-2 px-2">
                                <select data-id="${esc(t.id)}" data-on-change="updateCardTransactionCategory(this.dataset.id, this.value)" class="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
                                    ${CARD_CATEGORIES.map(c => `<option value="${esc(c.name)}" ${c.name === t.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                                </select>
                            </td>
                            <td class="py-1.5 px-2 text-right whitespace-nowrap">
                                <input type="text" inputmode="decimal" autocomplete="off" data-money="signed" data-money-ref="card" value="${fmtIn(t.amount)}" data-id="${esc(t.id)}" data-on-change="updateCardTransactionAmount(this.dataset.id, this.value)" class="w-24 text-right tabular-nums font-semibold px-2 py-1 rounded-lg bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-purple-500 focus:outline-none text-xs ${t.amount < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">
                            </td>
                            <td class="py-2 px-2 text-center">
                                <button type="button" data-id="${esc(t.id)}" data-on-click="deleteCardTransaction(this.dataset.id)" class="p-1 text-slate-400 hover:text-rose-500 transition" title="Excluir lançamento"><i class="ph-bold ph-trash"></i></button>
                            </td>
                        </tr>
                    `;
                }).join('');
            }

            chartEmpty('chart-card-categories', !(total > 0), 'Sem gastos neste filtro.');
            const canvas = document.getElementById('chart-card-categories');
            if (canvas && typeof Chart !== 'undefined') {
                const textColor = chartTokens().text;
                if (charts.cardCategories) charts.cardCategories.destroy();
                // Comparação: uma série por mês; sem isso, uma por tipo de gasto
                const by = cardFilters.month.length > 1 ? 'month' : cardFilters.brand.length > 1 ? 'brand' : null;
                const box = canvas.parentElement;
                const series = by ? msOptions(by).filter(o => cardFilters[by].includes(o[0])).sort((x, y) => by === 'month' ? x[0].localeCompare(y[0]) : 0) : [];
                box.style.height = '20rem'; // altura fixa, com qualquer número de seleções
                if (by && sortedCats.length > 0) {
                    const rows = [
                        ...gastos.map(g => ({ month: g.date.slice(0, 7), brand: g.tipo, cat: gastoCategory(g), v: Math.abs(g.amount) })),
                        ...list.map(t => ({ month: t.monthId, brand: t.card, cat: t.category, v: t.amount || 0 }))
                    ];
                    const palette = ['#059669', '#f97316', '#3b82f6', '#ec4899', '#eab308', '#64748b'];
                    charts.cardCategories = new Chart(canvas.getContext('2d'), {
                        type: 'bar',
                        data: {
                            labels: sortedCats.map(x => x[0]),
                            datasets: series.map(([id, label], i) => ({
                                label,
                                backgroundColor: ({ 'Nubank': '#8b5cf6', 'Mercado Pago': '#0ea5e9', 'Cartão de Joana': '#cdae4b', 'Outros': '#14b8a6' })[by === 'brand' ? id : ''] || palette[i % palette.length],
                                data: sortedCats.map(([c]) => round2(rows.filter(r => r[by] === id && r.cat === c).reduce((s, r) => s + r.v, 0)))
                            }))
                        },
                        options: {
                            indexAxis: 'y', responsive: true, maintainAspectRatio: false,
                            interaction: { mode: 'index', axis: 'y', intersect: false },
                            scales: { x: { stacked: true, ticks: { color: textColor, font: { size: 10 } } }, y: { stacked: true, ticks: { autoSkip: false, color: textColor, font: { size: 10 } } } },
                            plugins: {
                                legend: { position: 'bottom', labels: { color: textColor, font: { size: 10 }, boxWidth: 10 } },
                                tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatBRL(ctx.parsed.x)}` } }
                            }
                        }
                    });
                } else if (sortedCats.length > 0) {
                    charts.cardCategories = new Chart(canvas.getContext('2d'), {
                        type: 'doughnut',
                        data: {
                            labels: sortedCats.map(x => x[0]),
                            datasets: [{
                                data: sortedCats.map(x => x[1]),
                                backgroundColor: sortedCats.map(x => (CARD_CATEGORIES.find(c => c.name === x[0]) || { color: '#64748b' }).color),
                                borderWidth: 0
                            }]
                        },
                        options: {
                            responsive: true, maintainAspectRatio: false, cutout: '62%',
                            plugins: {
                                legend: { position: 'bottom', labels: { color: textColor, font: { size: 10 }, boxWidth: 10, padding: 10 } },
                                tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${formatBRL(ctx.parsed)}` } }
                            }
                        }
                    });
                }
            }
        }

var showAllMonths; // var: a tabela pode ser desenhada antes desta linha

function chartEmpty(canvasId, empty, message) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    const box = canvas.parentElement;
    let note = box.querySelector('.chart-empty');
    if (!note) { note = document.createElement('p'); note.className = 'chart-empty'; box.appendChild(note); }
    note.textContent = message;
    note.hidden = !empty;
    canvas.style.visibility = empty ? 'hidden' : '';
}

// Blocos recolhidos no celular e sempre abertos em telas maiores
const wideScreen = window.matchMedia('(min-width: 768px)');
function syncMobileCollapses() {
    document.querySelectorAll('details[data-mcollapse]').forEach(d => {
        d.open = wideScreen.matches;
        d.querySelector('summary').tabIndex = wideScreen.matches ? -1 : 0;
    });
}
wideScreen.addEventListener('change', syncMobileCollapses);
syncMobileCollapses();

// Desfoca tudo o que está fora do menu suspenso aberto. Desfoca os "vizinhos" do menu,
// e não usa uma película, para funcionar dentro do cabeçalho e dos quadros.
const OPEN_MENUS = [
    ['#theme-menu:not(.hidden)', el => el.parentElement, () => document.getElementById('theme-menu').classList.add('hidden')],
    ['.ms details[open]', el => el, el => { el.open = false; }],
    ['#quick-add-menu:not(.hidden)', el => el, () => window.closeQuickAddMenu()],
    ['#due-alert-popup:not(.hidden)', el => el.parentElement, () => toggleDueAlertsPopup()],
    ['#hdr-secondary.open', el => el, () => closeHeaderMenu()]
];
let blurRoot = null, closeBlurred = null;
function updateMenuBlur() {
    let root = null;
    for (const [selector, rootOf, close] of OPEN_MENUS) {
        const el = document.querySelector(selector);
        if (el) { root = rootOf(el); closeBlurred = () => close(el); break; }
    }
    if (root === blurRoot && (!root || root.isConnected)) return;
    blurRoot = root;
    document.querySelectorAll('.is-blurred').forEach(el => el.classList.remove('is-blurred'));
    for (let el = root; el && el !== document.body; el = el.parentElement) {
        for (const other of el.parentElement.children) {
            if (other !== el && !other.matches('script, style, dialog, #toast-container') &&
                !(root.id === 'quick-add-menu' && other.id === 'mobile-fab-btn') && !(root.id === 'hdr-secondary' && other.id === 'hdr-more-btn')) other.classList.add('is-blurred');
        }
    }
}
new MutationObserver(updateMenuBlur).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'open'] });
// Tocar no fundo desfocado só fecha o menu, sem acionar o que está por trás
window.addEventListener('click', e => {
    if (!blurRoot || !e.target.closest('.is-blurred')) return;
    e.preventDefault();
    e.stopPropagation();
    closeBlurred();
}, true);

// Categoria automática: primeiro o que já foi classificado nos cartões, depois as palavras-chave
function suggestCategory(desc) {
    const key = normalizeMerchantKey(desc);
    if (key && !(appState.cardRules || {})[key]) {
        const list = appState.cardTransactions || [];
        const names = list.map(t => [normalizeMerchantKey(t.description), t.category]).filter(x => x[0] && x[1] !== 'Outros');
        const hit = names.find(x => x[0] === key) || (key.length >= 4 && names.find(x => ` ${x[0]} `.includes(` ${key} `)));
        if (hit) return hit[1];
    }
    return detectCardCategory(desc);
}

document.addEventListener('input', e => {
    if (e.target.id !== 'gasto-desc') return;
    const select = document.getElementById('gasto-category');
    if (select.dataset.manual) return;
    const category = e.target.value.trim() ? suggestCategory(e.target.value) : 'Outros';
    select.value = category === 'Outros' ? '' : category;
});
document.addEventListener('change', e => {
    if (e.target.id === 'gasto-category') e.target.dataset.manual = '1';
});

// Ícone preenchido na aba atual da barra do celular
const bottomNav = document.getElementById('bottom-nav');
function fillActiveNavIcon() {
    bottomNav.querySelectorAll('.nav-item').forEach(item => {
        const on = item.getAttribute('aria-current') === 'page';
        const icon = item.querySelector('i');
        icon.classList.toggle('ph-fill', on);
        icon.classList.toggle('ph-bold', !on);
    });
}
new MutationObserver(fillActiveNavIcon).observe(bottomNav, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
fillActiveNavIcon();

// O sino vai para o topo no celular e volta a flutuar no computador
const smallHeader = window.matchMedia('(max-width: 1023px)');
function placeDueBell() {
    const bell = document.getElementById('due-alert-float');
    const eye = document.getElementById('privacy-toggle');
    bell.classList.toggle('in-header', smallHeader.matches);
    bell.classList.toggle('fixed', !smallHeader.matches);
    if (smallHeader.matches) eye.before(bell); else document.body.appendChild(bell);
}
smallHeader.addEventListener('change', placeDueBell);
placeDueBell();
