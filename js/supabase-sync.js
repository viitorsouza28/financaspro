(function initSupabaseCloudSync() {
  const SUPABASE_URL = 'https://eyvblvntbeyrnzpiuaiq.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_lKOgEFw3ttCl0cK0yvAdUg_eZpj7PFZ';
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

  let currentUser = null;
  let syncTimer = null;
  let isApplyingRemote = false;
  let isSyncing = false;
  // Só considera a nuvem como backup quando a última sincronização terminou sem erro.
  window.__cloudSyncHealthy = false;

  // Evita exibir o alerta antes da verificação inicial da sessão/nuvem.
  // Aguarda no mínimo 3s e a conclusão da consulta inicial; 8s é o limite
  // para não manter o lembrete escondido indefinidamente se a rede travar.
  window.__backupReminderReady = false;
  let initialCloudCheckFinished = false;
  let initialCloudDelayElapsed = false;
  let initialCloudReminderReleased = false;
  function releaseInitialBackupReminderCheck() {
    if (initialCloudReminderReleased || (!initialCloudCheckFinished && !initialCloudDelayElapsed)) return;
    if (!initialCloudCheckFinished && initialCloudDelayElapsed) return;
    if (!initialCloudDelayElapsed) return;
    initialCloudReminderReleased = true;
    window.__backupReminderReady = true;
    if (typeof window.updateBackupReminderBanner === 'function') window.updateBackupReminderBanner();
  }
  setTimeout(() => {
    initialCloudDelayElapsed = true;
    releaseInitialBackupReminderCheck();
  }, 3000);
  setTimeout(() => {
    // Fallback de segurança: em rede indisponível, libera o aviso após 8s.
    initialCloudCheckFinished = true;
    initialCloudDelayElapsed = true;
    releaseInitialBackupReminderCheck();
  }, 8000);
  function finishInitialCloudCheck() {
    initialCloudCheckFinished = true;
    releaseInitialBackupReminderCheck();
  }

  function setCloudBackupHealth(healthy) {
    window.__cloudSyncHealthy = Boolean(healthy);
    if (typeof window.updateBackupReminderBanner === 'function') window.updateBackupReminderBanner();
  }

  function setCloudBadge(text, state = 'local') {
    const badge = document.getElementById('sync-status-badge');
    if (!badge) return;
    window.__cloudOwnsBadge = true;
    badge.textContent = text;
    badge.onclick = openSupabaseAuthModal;
    badge.title = 'Clique para gerenciar login e sincronização na nuvem';
    badge.className = 'text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border transition cursor-pointer ';
    if (state === 'synced') {
      badge.className += 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20';
    } else if (state === 'syncing') {
      badge.className += 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20';
    } else if (state === 'error') {
      badge.className += 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20';
    } else {
      badge.className += 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20';
    }
  }

  window.openSupabaseAuthModal = function () {
    const modal = document.getElementById('supabase-auth-modal');
    const loginForm = document.getElementById('supabase-login-form');
    const accountBox = document.getElementById('supabase-account-box');
    const errEl = document.getElementById('sb-auth-error');
    if (errEl) errEl.classList.add('hidden');
    if (currentUser) {
      loginForm.classList.add('hidden');
      accountBox.classList.remove('hidden');
      document.getElementById('sb-user-email').textContent = currentUser.email || '';
    } else {
      accountBox.classList.add('hidden');
      loginForm.classList.remove('hidden');
    }
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  };

  window.closeSupabaseAuthModal = function () {
    const modal = document.getElementById('supabase-auth-modal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  };

  window.handleSupabaseLogin = async function (e) {
    e.preventDefault();
    const email = document.getElementById('sb-email').value.trim();
    const password = document.getElementById('sb-password').value;
    const btn = document.getElementById('sb-login-submit');
    const errEl = document.getElementById('sb-auth-error');
    btn.disabled = true;
    btn.textContent = 'Entrando...';
    errEl.classList.add('hidden');

    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    btn.disabled = false;
    btn.textContent = 'Entrar e Sincronizar';

    if (error) {
      errEl.textContent = 'Falha no login: ' + error.message;
      errEl.classList.remove('hidden');
      return;
    }
    currentUser = data.user;
    closeSupabaseAuthModal();
    await syncFromSupabaseNow(false);
    if (typeof showToast === 'function') showToast('Conectado à nuvem.', 'success');
  };

  window.handleSupabaseLogout = async function () {
    await sb.auth.signOut();
    currentUser = null;
    setCloudBackupHealth(false);
    setCloudBadge('Offline • Fazer Login', 'local');
    closeSupabaseAuthModal();
    if (typeof showToast === 'function') showToast('Desconectado da nuvem.', 'info');
  };

  // ---------------------------------------------------------------------------
  // Sincronização segura:
  //  - CLOUD_TS_KEY guarda a versão da nuvem que este aparelho viu por último.
  //  - DIRTY_KEY marca que há alterações locais ainda não enviadas.
  //  - O envio só grava se a nuvem ainda estiver nessa mesma versão; se outro
  //    aparelho gravou antes, abre a escolha de conflito em vez de sobrescrever.
  //  - Antes de trocar os dados locais, a versão atual vira uma cópia de segurança.
  // ---------------------------------------------------------------------------
  const CLOUD_TS_KEY = 'financas_pro_cloud_updated_at';
  const DIRTY_KEY = 'financas_pro_cloud_dirty';
  let pendingPush = false;
  let changeSeq = 0;
  let conflictOpen = false;

  function getCloudTs() { try { return localStorage.getItem(CLOUD_TS_KEY); } catch (e) { return null; } }
  function setCloudTs(v) { if (v) storageSet(CLOUD_TS_KEY, v); }
  function setDirty(v) { storageSet(DIRTY_KEY, v ? '1' : '0'); }
  function sameTs(x, y) {
    if (!x || !y) return false;
    if (x === y) return true;
    const px = Date.parse(x), py = Date.parse(y);
    return !isNaN(px) && px === py;
  }
  function isDirty() {
    let flag = null;
    flag = storageGet(DIRTY_KEY);
    if (flag === '1') return true;
    if (flag === '0') return false;
    // Primeira execução após a atualização: usa a data da última alteração local
    const localTs = Date.parse(window.appState?.updatedAt || 0) || 0;
    const baseTs = Date.parse(getCloudTs() || 0) || 0;
    return Boolean(window.__loadedFromStorage && localTs > baseTs + 2000);
  }

  function persistLocal() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(window.appState)); }
    catch (e) { console.warn('Não foi possível gravar localmente:', e); }
  }

  function saveStateAsBackup(stateObj, label) {
    try {
      const list = typeof getBackups === 'function' ? getBackups() : [];
      list.unshift({ ts: Date.now(), label: label + ' — ' + new Date().toLocaleString('pt-BR'), data: JSON.stringify(stateObj) });
      while (list.length > 7) list.pop();
      localStorage.setItem('financas_pro_backups_v1', JSON.stringify(list));
      return true;
    } catch (e) {
      console.warn('Falha ao guardar cópia de segurança:', e);
      return false;
    }
  }

  function applyRemoteState(remote, notify, message) {
    isApplyingRemote = true;
    try {
      saveStateAsBackup(window.appState, 'Antes de baixar da nuvem');
      const merged = typeof normalizeState === 'function'
        ? normalizeState({ ...createZeroData(), ...remote.state })
        : remote.state;
      merged.updatedAt = remote.updated_at || merged.updatedAt || new Date().toISOString();
      if (typeof window.setGlobalAppState === 'function') {
        window.setGlobalAppState(merged);
      } else {
        window.appState = merged;
      }
      persistLocal();
      setCloudTs(remote.updated_at || merged.updatedAt);
      setDirty(false);
      setCloudBackupHealth(true);
      if (typeof renderAll === 'function') renderAll();
      setCloudBadge('Nuvem Sincronizada', 'synced');
      if (notify && typeof showToast === 'function') showToast(message || 'Dados sincronizados da nuvem!', 'success');
    } finally {
      isApplyingRemote = false;
    }
  }

  async function fetchRemote() {
    const { data, error } = await sb
      .from('user_finances')
      .select('state, updated_at')
      .eq('user_id', currentUser.id)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  function isValidRemote(remote) {
    return Boolean(remote && remote.state && Array.isArray(remote.state.months));
  }

  function openConflictModal(remote) {
    if (conflictOpen) return;
    conflictOpen = true;
    setCloudBackupHealth(false);
    setCloudBadge('Conflito • Resolver', 'error');
    const modal = document.getElementById('sync-conflict-modal');
    const detail = document.getElementById('sync-conflict-detail');
    const fmt = (v) => { const d = new Date(v); return isNaN(d.getTime()) ? 'data desconhecida' : d.toLocaleString('pt-BR'); };
    detail.textContent = 'Nuvem: ' + fmt(remote.updated_at) + ' • Este aparelho: ' + fmt(window.appState?.updatedAt);
    const close = () => {
      conflictOpen = false;
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    };
    document.getElementById('sync-conflict-use-cloud').onclick = () => {
      close();
      applyRemoteState(remote, true, 'Dados da nuvem aplicados. A versão deste aparelho ficou nas cópias de segurança.');
    };
    document.getElementById('sync-conflict-keep-local').onclick = async () => {
      close();
      saveStateAsBackup(remote.state, 'Versão da nuvem substituída');
      await writeToCloud({ notify: true, force: true });
    };
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  // Grava na nuvem. Sem "force", só grava se a nuvem ainda estiver na versão conhecida.
  async function writeToCloud({ notify = false, force = false } = {}) {
    if (!currentUser || isApplyingRemote) return;
    if (conflictOpen && !force) return;
    if (isSyncing) { pendingPush = true; return; }
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    isSyncing = true;
    setCloudBadge('Sincronizando...', 'syncing');
    const seqAtStart = changeSeq;
    let conflictRemote = null;
    try {
      const nowIso = new Date().toISOString();
      window.appState.updatedAt = nowIso;
      persistLocal();
      const payload = { user_id: currentUser.id, state: window.appState, updated_at: nowIso };
      const base = getCloudTs();
      let saved = null;

      if (force) {
        const { data, error } = await sb.from('user_finances').upsert(payload, { onConflict: 'user_id' }).select('updated_at');
        if (error) throw error;
        saved = data && data[0];
      } else {
        if (base) {
          // Atualiza somente se ninguém gravou depois da versão que este aparelho conhece
          const { data, error } = await sb.from('user_finances')
            .update({ state: payload.state, updated_at: payload.updated_at })
            .eq('user_id', currentUser.id)
            .eq('updated_at', base)
            .select('updated_at');
          if (error) throw error;
          saved = data && data[0];
        }
        if (!saved) {
          const remote = await fetchRemote();
          if (!remote) {
            const { data, error } = await sb.from('user_finances').insert(payload).select('updated_at');
            if (error) throw error;
            saved = data && data[0];
          } else if (isValidRemote(remote)) {
            conflictRemote = remote;
          } else {
            // Linha existente sem dados válidos: pode ser substituída com segurança
            const { data, error } = await sb.from('user_finances').upsert(payload, { onConflict: 'user_id' }).select('updated_at');
            if (error) throw error;
            saved = data && data[0];
          }
        }
      }

      if (conflictRemote) {
        setDirty(true);
      } else {
        setCloudTs((saved && saved.updated_at) || payload.updated_at);
        if (changeSeq === seqAtStart) {
          setDirty(false);
          setCloudBackupHealth(true);
        } else {
          pendingPush = true;
          setCloudBackupHealth(false);
        }
        setCloudBadge('Nuvem Sincronizada', 'synced');
        if (notify && typeof showToast === 'function') showToast('Dados salvos na nuvem com sucesso!', 'success');
      }
    } catch (error) {
      console.error('Erro Supabase gravação:', error);
      setDirty(true);
      setCloudBackupHealth(false);
      setCloudBadge('Erro na Nuvem', 'error');
      if (notify && typeof showToast === 'function') showToast('Erro ao enviar para nuvem: ' + (error.message || 'falha de conexão'), 'error');
    } finally {
      isSyncing = false;
    }
    if (conflictRemote) { pendingPush = false; openConflictModal(conflictRemote); return; }
    if (pendingPush) { pendingPush = false; window.scheduleSupabasePush(); }
  }

  window.pushToSupabaseNow = function (notify = false) {
    return writeToCloud({ notify, force: false });
  };

  // notify = true: pedido manual ("Baixar da Nuvem") — aplica a nuvem, guardando a versão local como cópia.
  window.syncFromSupabaseNow = async function (notify = false) {
    if (!currentUser || isSyncing || conflictOpen) return;
    isSyncing = true;
    setCloudBadge('Buscando Nuvem...', 'syncing');
    let next = null;
    let remote = null;
    try {
      remote = await fetchRemote();
      if (!isValidRemote(remote)) {
        next = 'push'; // primeira vez na nuvem: envia os dados locais
      } else {
        const remoteChanged = !sameTs(remote.updated_at, getCloudTs());
        const dirty = isDirty();
        if (notify) {
          next = 'apply';
        } else if (remoteChanged && dirty) {
          next = 'conflict';
        } else if (remoteChanged) {
          next = 'apply';
        } else if (dirty) {
          next = 'push';
        } else {
          setCloudBackupHealth(true);
          setCloudBadge('Nuvem Sincronizada', 'synced');
        }
      }
    } catch (error) {
      console.error('Erro Supabase select:', error);
      setCloudBackupHealth(false);
      setCloudBadge('Erro na Nuvem', 'error');
      if (notify && typeof showToast === 'function') showToast('Erro ao buscar da nuvem: ' + (error.message || 'falha de conexão'), 'error');
    } finally {
      isSyncing = false;
    }
    if (next === 'apply') {
      applyRemoteState(remote, notify, 'Dados baixados da nuvem. A versão anterior deste aparelho ficou nas cópias de segurança.');
    } else if (next === 'conflict') {
      openConflictModal(remote);
    } else if (next === 'push') {
      await writeToCloud({ notify, force: false });
    }
    if (pendingPush && !conflictOpen) { pendingPush = false; window.scheduleSupabasePush(); }
  };

  window.scheduleSupabasePush = function () {
    if (isApplyingRemote) return;
    changeSeq++;
    setDirty(true); // marca mesmo sem login, para subir quando entrar
    setCloudBackupHealth(false);
    if (!currentUser || conflictOpen) return;
    if (syncTimer) clearTimeout(syncTimer);
    setCloudBadge('Salvando na Nuvem...', 'syncing');
    syncTimer = setTimeout(() => {
      syncTimer = null;
      writeToCloud({ notify: false, force: false });
    }, 900);
  };

  // Envia imediatamente quando a aba é ocultada ou fechada antes dos 900ms.
  // (O navegador pode encerrar antes de concluir; nesse caso a alteração fica marcada
  //  como pendente e sobe na próxima abertura.)
  function flushPendingPush() {
    if (syncTimer && currentUser) writeToCloud({ notify: false, force: false });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingPush();
  });
  window.addEventListener('pagehide', flushPendingPush);
  window.addEventListener('beforeunload', flushPendingPush);

  // Ao voltar para a aba ou recuperar a conexão, confere se outro aparelho alterou algo
  let lastAutoCheck = 0;
  function autoCheckCloud() {
    if (!currentUser || document.visibilityState !== 'visible') return;
    if (Date.now() - lastAutoCheck < 15000) return;
    lastAutoCheck = Date.now();
    window.syncFromSupabaseNow(false);
  }
  document.addEventListener('visibilitychange', autoCheckCloud);
  window.addEventListener('online', autoCheckCloud);

  // Verifica sessão ao abrir a página
  sb.auth.getSession().then(async ({ data }) => {
    if (data && data.session && data.session.user) {
      currentUser = data.session.user;
      await syncFromSupabaseNow(false);
    } else {
      setCloudBackupHealth(false);
      setCloudBadge('Nuvem Offline • Entrar', 'local');
    }
  }).catch((error) => {
    console.error('Erro ao verificar sessão Supabase:', error);
    setCloudBackupHealth(false);
    setCloudBadge('Erro na Nuvem', 'error');
  }).finally(() => {
    finishInitialCloudCheck();
  });

  sb.auth.onAuthStateChange((_event, session) => {
    currentUser = session?.user || null;
    if (!currentUser) {
      setCloudBackupHealth(false);
      setCloudBadge('Nuvem Offline • Entrar', 'local');
    }
  });
})();
