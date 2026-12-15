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
            deltaEl.className = `px-2 py-0.5 rounded-full text-xs font-bold ${mb >= 0 ? 'sem-badge-in' : 'sem-badge-out'}`;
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
            <div class="w-11 h-11 rounded-2xl bg-indigo-500/10 text-indigo-500 flex items-center justify-center">
                <i class="ph-bold ${icon} text-2xl"></i>
            </div>
            <p class="text-sm text-slate-600 dark:text-slate-300 max-w-xs">${text}</p>
            ${btnLabel ? `<button type="button" data-on-click="${actionCode}" class="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition"><i class="ph-bold ph-plus"></i><span>${btnLabel}</span></button>` : ''}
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
                        <div class="text-sm font-bold text-slate-900 dark:text-white">${esc(loan.name)}</div>
                        <div class="text-xs text-slate-500">Empréstimo: ${formatDateBR(loan.date)} · Venc.: ${formatDateBR(loan.dueDate)}</div>
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-xs font-semibold ${loan.badgeClass}">${loan.status}</span>
                </div>
                <div class="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs">
                    <div><span class="text-slate-400 block">Principal</span><strong class="money-val">${formatBRL(loan.principal)}</strong></div>
                    <div><span class="text-slate-400 block">Recebido</span><strong class="sem-in money-val">${formatBRL(shownPaid)}</strong></div>
                    <div><span class="text-slate-400 block">Saldo</span><strong class="sem-warn money-val">${formatBRL(shownRem)}</strong></div>
                </div>
                <div class="flex items-center justify-end gap-2 pt-1">
                    ${loan.remaining > 0.005 && !loan.isFuture ? `<button type="button" data-on-click="openPaymentModal('${esc(loan.id)}')" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold">+ Receber</button>` : ''}
                    <button type="button" data-on-click="openNoteModal('${esc(loan.id)}')" aria-label="Observação" class="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"><i class="ph-bold ph-note-pencil"></i></button>
                    <button type="button" data-on-click="copyLoanSummary('${esc(loan.id)}')" aria-label="Copiar resumo" class="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"><i class="ph-bold ph-copy"></i></button>
                    <button type="button" data-on-click="deleteLoan(${loan.origIdx})" aria-label="Excluir empréstimo" class="p-2 rounded-xl bg-rose-500/10 sem-out"><i class="ph-bold ph-trash"></i></button>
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
            ...gastos.map(g => ({ id: g.id, title: g.desc, sub: `${g.tipo} · ${formatDateBR(g.date)}`, amount: Math.abs(g.amount), isGasto: true })),
            ...list.map(t => ({ id: t.id, title: t.description, sub: `${t.card} · ${t.category} · ${formatDateBR(t.date)}`, amount: t.amount, isGasto: false }))
        ];
        mobileBox.innerHTML = items.map(it => `<div class="p-3.5 flex items-center justify-between gap-3">
            <div class="min-w-0">
                <div class="text-sm font-semibold text-slate-900 dark:text-white truncate">${esc(it.title)}</div>
                <div class="text-xs text-slate-500 truncate">${esc(it.sub)}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <span class="text-sm font-bold sem-out money-val">${formatBRL(it.amount)}</span>
                <button type="button" aria-label="Excluir lançamento" data-on-click="${it.isGasto ? `deleteGastoEntry('${esc(it.id)}', false)` : `deleteCardTransaction('${esc(it.id)}')`}" class="p-2 rounded-xl text-slate-400 hover:text-rose-500"><i class="ph-bold ph-trash"></i></button>
            </div>
        </div>`).join('');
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
