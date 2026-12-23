(function enhanceUX() {
    const TAB_TITLES = {
        painel: 'Painel & Caixa',
        controle: 'Controle Mensal',
        emprestimos: 'Empréstimos',
        cartoes: 'Cartões & Gastos',
        graficos: 'Gráficos & Análise',
        guia: 'Como Funciona'
    };

    // 1. Cabeçalho desktop: atualiza título da aba e exibe Caixa Líquido ao rolar
    const origSwitchTab = window.switchTab;
    window.switchTab = function (tabName) {
        if (typeof origSwitchTab === 'function') origSwitchTab(tabName);
        const titleEl = document.getElementById('desktop-tab-title');
        if (titleEl) titleEl.textContent = TAB_TITLES[tabName] || 'FinançasPro';
        const fab = document.getElementById('mobile-fab-btn');
        if (fab) {
            const labels = {
                painel: 'Ajustar caixa',
                controle: 'Novo lançamento datado',
                emprestimos: 'Novo empréstimo',
                cartoes: 'Novo gasto',
                graficos: 'Novo empréstimo',
                guia: 'Novo lançamento'
            };
            fab.setAttribute('aria-label', labels[tabName] || 'Adicionar');
        }
    };

    window.addEventListener('scroll', () => {
        const pill = document.getElementById('header-scroll-cash');
        if (!pill) return;
        const show = window.scrollY > 140;
        pill.classList.toggle('hidden', !show);
        pill.classList.toggle('lg:inline-flex', show);
    }, { passive: true });

    // 2. Botão flutuante "+" no celular contextual por aba
    window.handleMobileFabClick = function () {
        const menu = document.getElementById('quick-add-menu');
        const btn = document.getElementById('mobile-fab-btn');
        const open = menu.classList.contains('hidden');
        menu.classList.toggle('hidden', !open);
        btn.setAttribute('aria-expanded', String(open));
        const bell = document.getElementById('due-alert-float'); if (bell) bell.style.visibility = open ? 'hidden' : '';
        const icon = btn.querySelector('i');
        if (icon) icon.style.transform = open ? 'rotate(45deg)' : '';
        if (icon) icon.style.transition = 'transform .2s';
        if (open) { const first = menu.querySelector('[role="menuitem"]'); if (first) first.focus(); }
    };
    window.closeQuickAddMenu = function () {
        const menu = document.getElementById('quick-add-menu');
        if (!menu || menu.classList.contains('hidden')) return;
        menu.classList.add('hidden');
        const btn = document.getElementById('mobile-fab-btn');
        btn.setAttribute('aria-expanded', 'false');
        const bell = document.getElementById('due-alert-float'); if (bell) bell.style.visibility = '';
        const icon = btn.querySelector('i'); if (icon) icon.style.transform = '';
    };
    window.quickAddGo = function (kind) {
        const map = { caixa: ['painel', '#bank-actual-input'], data: ['controle', '#ent-date'], emprestimo: ['emprestimos', '#loan-name'], gasto: ['cartoes', '#gasto-date'] };
        const [tab, selector] = map[kind] || map.caixa;
        window.closeQuickAddMenu();
        window.switchTab(tab);
        setTimeout(() => {
            const el = document.querySelector(selector);
            if (!el) return;
            el.closest('details')?.setAttribute('open', '');
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.focus({ preventScroll: true });
            const box = el.closest('form') || el.parentElement;
            if (box) { box.classList.add('ring-2', 'ring-indigo-500', 'ring-offset-2', 'dark:ring-offset-slate-950'); setTimeout(() => box.classList.remove('ring-2', 'ring-indigo-500', 'ring-offset-2', 'dark:ring-offset-slate-950'), 1600); }
        }, 120);
    };
    document.addEventListener('click', (e) => {
        if (!e.target.closest('#quick-add-menu') && !e.target.closest('#mobile-fab-btn')) window.closeQuickAddMenu();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.closeQuickAddMenu(); });

    // 4. Microanimação nos KPIs + sincronização do caixa no cabeçalho + variação mensal
    const origRenderDashboard = window.renderDashboard;
    window.renderDashboard = function (m) {
        if (typeof origRenderDashboard === 'function') origRenderDashboard(m);
        const hdrVal = document.getElementById('header-scroll-cash-val');
        if (hdrVal) hdrVal.textContent = formatBRL(m.cashToday);

        const refMonth = m.computedMonths.find(x => x.id === m.refMonthId);
        const deltaEl = document.getElementById('kpi-cash-month-delta');
        if (deltaEl && refMonth) {
            const mb = refMonth.monthBalance;
            deltaEl.textContent = `Mês: ${mb >= 0 ? '+' : ''}${formatBRL(mb)}`;
            deltaEl.className = `text-sm font-medium tabular-nums ${mb >= 0 ? 'sem-in' : 'sem-out'}`;
        }

        ['kpi-cash-today', 'kpi-loans-receivable', 'kpi-net-worth-today', 'kpi-projected-total'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.classList.remove('kpi-pulse');
            void el.offsetWidth;
            el.classList.add('kpi-pulse');
        });
    };

    // 5. Estados vazios acolhedores + Cartões empilhados no celular (Empréstimos)
    function emptyStateHTML(icon, text, btnLabel, actionCode) {
        return `<div class="py-8 px-4 text-center flex flex-col items-center justify-center gap-2.5">
            <div class="w-11 h-11 rounded-xl text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <i class="ph-bold ${icon} text-2xl"></i>
            </div>
            <p class="text-sm text-slate-600 dark:text-slate-300 max-w-xs">${text}</p>
            ${btnLabel ? `<button type="button" data-on-click="${actionCode}" class="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"><i class="ph-bold ph-plus"></i><span>${btnLabel}</span></button>` : ''}
        </div>`;
    }

    const origRenderLoans = window.renderLoansTable;
    window.renderLoansTable = function (m) {
        if (typeof origRenderLoans === 'function') origRenderLoans(m);
        const mobileBox = document.getElementById('loans-mobile-cards');
        if (!mobileBox) return;
        const list = m.computedLoans.filter(l => {
            if (loanFilter === 'open') return !l.isFuture && l.remainingToday > 0.005;
            if (loanFilter === 'overdue') return l.status === 'Atrasado';
            if (loanFilter === 'paid') return l.status === 'Quitado';
            return true;
        });
        if (list.length === 0) {
            mobileBox.innerHTML = emptyStateHTML('ph-hand-coins', 'Nenhum empréstimo encontrado aqui.', 'Adicionar empréstimo', "focusField('loan-name')");
            return;
        }
        mobileBox.innerHTML = list.map(loan => {
            const shownPaid = loan.isFuture ? 0 : loan.paidAsOf;
            const shownRem = loan.isFuture ? loan.totalDue : loan.remainingToday;
            return `<div class="p-4 space-y-2.5">
                <div class="flex items-start justify-between gap-2">
                    <div>
                        <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">${esc(loan.name)}</div>
                        <div class="text-xs text-slate-500">Empréstimo: ${formatDateBR(loan.date)} · Venc.: ${formatDateBR(loan.dueDate)}</div>
                    </div>
                    <span class="text-xs font-medium ${loan.badgeClass}">${loan.status}</span>
                </div>
                <div class="grid grid-cols-3 gap-2 py-2.5 border-y border-slate-100 dark:border-slate-800 text-xs">
                    <div><span class="text-slate-400 block">Principal</span><strong class="money-val">${formatBRL(loan.principal)}</strong></div>
                    <div><span class="text-slate-400 block">Recebido</span><strong class="sem-in money-val">${formatBRL(shownPaid)}</strong></div>
                    <div><span class="text-slate-400 block">Saldo</span><strong class="font-semibold text-slate-900 dark:text-slate-100 money-val">${formatBRL(shownRem)}</strong></div>
                </div>
                <div class="flex items-center justify-end gap-2 pt-1">
                    ${loan.remaining > 0.005 && !loan.isFuture ? `<button type="button" data-on-click="openPaymentModal('${esc(loan.id)}')" class="min-h-[2.75rem] px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium">+ Receber</button>` : ''}
                    <button type="button" data-on-click="openNoteModal('${esc(loan.id)}')" aria-label="Observação" class="w-11 h-11 inline-flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><i class="ph-bold ph-note-pencil"></i></button>
                    <button type="button" data-on-click="copyLoanSummary('${esc(loan.id)}')" aria-label="Copiar resumo" class="w-11 h-11 inline-flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><i class="ph-bold ph-copy"></i></button>
                    <button type="button" data-on-click="deleteLoan(${loan.origIdx})" aria-label="Excluir empréstimo" class="w-11 h-11 inline-flex items-center justify-center rounded-lg sem-out hover:bg-slate-100 dark:hover:bg-slate-800"><i class="ph-bold ph-trash"></i></button>
                </div>
            </div>`;
        }).join('');
    };

    // 6. Cartões empilhados no celular (Lançamentos Detalhados)
    const origRenderCards = window.renderCardsTab;
    window.renderCardsTab = function () {
        if (typeof origRenderCards === 'function') origRenderCards();
        const mobileBox = document.getElementById('cards-mobile-cards');
        if (!mobileBox) return;
        const list = typeof getFilteredCardTransactions === 'function' ? getFilteredCardTransactions() : [];
        const gastos = typeof getFilteredGastos === 'function' ? getFilteredGastos() : [];
        if (list.length === 0 && gastos.length === 0) {
            mobileBox.innerHTML = emptyStateHTML('ph-credit-card', 'Nenhum lançamento neste filtro.', 'Lançar gasto', "focusField('gasto-desc')");
            return;
        }
        const items = [
            ...gastos.map(g => ({ id: g.id, title: g.desc, sub: `Lançamento · ${gastoCategory(g)} · ${formatDateBR(g.date)}${g.total > 1 ? ` · Parcela ${g.parcela}/${g.total}` : ''}`, amount: Math.abs(g.amount), isGasto: true })),
            ...list.map(t => ({ id: t.id, title: t.description, logo: brandLogo(t.card), sub: `${t.category} · ${formatDateBR(t.date)}`, amount: t.amount, isGasto: false }))
        ];
        mobileBox.innerHTML = items.map(it => `<button type="button" class="m-item" data-id="${esc(it.id)}" data-kind="${it.isGasto ? 'gasto' : 'card'}">
            <span class="min-w-0">
                <span class="two-lines text-sm font-semibold text-slate-900 dark:text-white">${esc(it.title)}</span>
                <span class="block text-xs text-slate-500">${it.logo ? it.logo + ' ' : ''}${esc(it.sub)}</span>
            </span>
            <span class="flex items-center gap-2 shrink-0"><span class="text-sm font-semibold sem-out money-val">${formatBRL(it.amount)}</span><i class="ph-bold ph-caret-right text-slate-400" aria-hidden="true"></i></span>
        </button>`).join('');
        mobileBox.onclick = e => {
            const row = e.target.closest('.m-item');
            if (row) openItemSheet(row.dataset.id, row.dataset.kind);
        };
    };

    // 7. Spinner discreto no selo de sincronização quando sincronizando
    const badgeObserver = new MutationObserver(() => {
        const badge = document.getElementById('sync-status-badge');
        if (!badge) return;
        const txt = badge.textContent || '';
        if (/sincronizando|salvando|buscando/i.test(txt) && !badge.querySelector('.sync-spinner')) {
            badge.innerHTML = `<span class="sync-spinner" aria-hidden="true"></span>${esc(txt)}`;
        }
    });
    const badgeEl = document.getElementById('sync-status-badge');
    if (badgeEl) badgeObserver.observe(badgeEl, { childList: true, characterData: true, subtree: true });

    // Sincroniza título inicial da aba ativa
    const initTab = localStorage.getItem('financas_pro_tab_v1') || 'painel';
    const titleEl = document.getElementById('desktop-tab-title');
    if (titleEl) titleEl.textContent = TAB_TITLES[initTab] || 'Painel & Caixa';
})();


(function navMotion() {
    const ORDER = ['painel', 'controle', 'emprestimos', 'cartoes', 'graficos', 'guia'];
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const root = document.documentElement;
    const side = document.getElementById('app-sidebar');
    const bar = document.getElementById('bottom-nav');
    const main = document.querySelector('main');
    let touched = false, anim = null;
    ['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, () => { touched = true; }, { once: true, passive: true, capture: true }));

    // 1. Indicadores deslizantes: posição calculada a partir do item ativo
    function place() {
        const b = bar && bar.querySelector('.nav-item[aria-current="page"]');
        if (b && b.offsetParent) bar.style.setProperty('--bn-x', b.offsetLeft + 'px');
        const s = side && side.querySelector('.nav-item[aria-current="page"]');
        if (s && s.offsetParent) { side.style.setProperty('--sb-y', s.offsetTop + 'px'); side.style.setProperty('--sb-h', s.offsetHeight + 'px'); }
    }
    const origSwitch = window.switchTab;
    window.switchTab = function (tab) {
        const prev = document.querySelector('.tab-view:not(.hidden)');
        const pi = prev ? ORDER.indexOf(prev.id.replace('view-', '')) : -1;
        if (typeof origSwitch === 'function') origSwitch.apply(this, arguments);
        place();
        if (anim) { anim.cancel(); anim = null; }
        const nu = document.getElementById('view-' + tab), ni = ORDER.indexOf(tab);
        if (!touched || !nu || pi < 0 || ni < 0 || pi === ni) return;
        const d = ni > pi ? 1 : -1;
        anim = nu.animate(reduce.matches ? [{ opacity: 0 }, { opacity: 1 }]
            : [{ transform: 'translateX(' + (d * 20) + 'px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
            { duration: reduce.matches ? 90 : 210, easing: 'cubic-bezier(.2,.8,.2,1)' });
    };
    place();
    window.addEventListener('load', place);
    window.addEventListener('resize', place);
    window.addEventListener('orientationchange', place);
    if (window.ResizeObserver) { const ro = new ResizeObserver(place); if (side) ro.observe(side); if (bar) ro.observe(bar); }
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('nav-ready')));

    // 2. Esconde a barra e o botão "+" enquanto o teclado virtual está aberto
    const isText = el => el && el.matches && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=range]),textarea,select');
    document.addEventListener('focusin', e => { if (isText(e.target)) document.body.classList.add('kb-open'); });
    document.addEventListener('focusout', () => setTimeout(() => { if (!isText(document.activeElement)) document.body.classList.remove('kb-open'); }, 60));

    // 3. Elasticidade no fim da página (só toque; só o conteúdo de <main> se move)
    if (!main) return;
    const MAX = 50;
    let sy = 0, ly = 0, on = false, back = null;
    const atEnd = () => window.innerHeight + window.scrollY >= root.scrollHeight - 1;
    const blocked = t => t.closest && t.closest('input,textarea,select,[role=dialog],[id$="-modal"],#quick-add-menu,#due-alert-float,.overflow-x-auto,.overflow-y-auto,.overflow-auto,#monthly-table-wrap');
    window.addEventListener('touchstart', e => {
        if (blocked(e.target) || e.touches.length > 1) return;
        ly = sy = e.touches[0].clientY; on = false;
        if (back) { back.cancel(); back = null; }
        if (atEnd() && window.scrollY > 0) root.classList.add('lock');
    }, { passive: true });
    window.addEventListener('touchmove', e => {
        if (reduce.matches || e.touches.length > 1) return;
        const y = e.touches[0].clientY;
        if (!on && atEnd() && y < ly && !blocked(e.target)) { on = true; sy = ly; }
        if (on) main.style.transform = 'translateY(' + (-(MAX * (1 - Math.exp(-Math.max(0, sy - y) / 130)))) + 'px)';
        ly = y;
    }, { passive: true });
    function end() {
        root.classList.remove('lock');
        if (!on) return;
        on = false;
        const m = new DOMMatrix(getComputedStyle(main).transform).m42;
        main.style.transform = '';
        back = main.animate([{ transform: 'translateY(' + m + 'px)' }, { transform: 'none' }], { duration: 350, easing: 'cubic-bezier(.2,.9,.3,1)' });
        back.onfinish = () => { back = null; };
    }
    window.addEventListener('touchend', end, { passive: true });
    window.addEventListener('touchcancel', end, { passive: true });
})();

function openItemSheet(id, kind) {
    const isGasto = kind === 'gasto';
    const item = ((isGasto ? appState.entries : appState.cardTransactions) || []).find(x => x.id === id);
    if (!item) return;
    const current = isGasto ? gastoCategory(item) : item.category;
    let sheet = document.getElementById('item-sheet');
    if (!sheet) { sheet = document.createElement('dialog'); sheet.id = 'item-sheet'; document.body.appendChild(sheet); }
    sheet.innerHTML = `<div class="sheet-head"><strong>${esc(isGasto ? item.desc : item.description)}</strong><button type="button" data-act="close" aria-label="Fechar">✕</button></div>
        <p>Categoria</p>
        <div class="sheet-cats">${CARD_CATEGORIES.map(c => `<button type="button" data-cat="${esc(c.name)}" aria-pressed="${c.name === current}">${esc(c.name)}</button>`).join('')}</div>
        <button type="button" class="sheet-del" data-act="del">${isGasto && item.total > 1 ? `Excluir esta parcela (${item.parcela}/${item.total})` : 'Excluir lançamento'}</button>
        ${isGasto && item.total > 1 ? '<button type="button" class="sheet-del" data-act="all">Excluir todas as parcelas</button>' : ''}`;
    sheet.onclick = e => {
        if (e.target === sheet) return sheet.close();
        const b = e.target.closest('button');
        if (!b) return;
        sheet.close();
        if (b.dataset.cat && b.dataset.cat !== current) (isGasto ? updateGastoCategory : updateCardTransactionCategory)(id, b.dataset.cat);
        else if (b.dataset.act === 'del') isGasto ? deleteGastoEntry(id, false) : deleteCardTransaction(id);
        else if (b.dataset.act === 'all') deleteGastoEntry(id, true);
    };
    sheet.showModal();
}
