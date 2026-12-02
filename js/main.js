import { APP_CONFIG, PROTOCOL_VERSION } from './config.js';
import { SenderRoom, ReceiverLink } from './session.js';
import {
  sendFileFromOffset,
  TransferReceiver,
  DiskWriter,
  OpfsWriter,
  MemoryWriter,
  parseControl,
} from './transfer.js';
import {
  collectFromDrop,
  collectFromFileList,
  buildZipPackage,
  cleanupOpfs,
  removeOpfsFile,
  canUseOpfs,
  packageRootName,
  PackageError,
} from './zip.js';
import {
  buildJoinUrl,
  clamp,
  createId,
  detectReceiveCapabilities,
  formatBytes,
  formatEta,
  formatPercent,
  formatSpeed,
  generateCode,
  generateSecret,
  getFileKind,
  getInitials,
  isAbortError,
  isValidCode,
  normalizeReceiverName,
  parseJoinHash,
  randomToken,
  sanitizeFileName,
  SpeedMeter,
} from './utils.js';
import { initEffects, setCursorSuppressed } from './effects.js';

const $ = (id) => document.getElementById(id);

const dom = {
  views: {
    landing: $('view-landing'),
    sender: $('view-sender'),
    receiver: $('view-receiver'),
  },
  alert: $('alert'),
  alertMessage: $('alert-message'),
  alertAction: $('alert-action'),
  alertDismiss: $('alert-dismiss'),
  announcer: $('app-announcer'),

  btnSend: $('btn-send'),
  btnReceive: $('btn-receive'),

  btnSenderBack: $('btn-sender-back'),
  senderSignal: $('sender-signal'),
  senderCode: $('sender-code'),
  btnCopyCode: $('btn-copy-code'),
  btnCopyLink: $('btn-copy-link'),
  btnShowQr: $('btn-show-qr'),
  btnLock: $('btn-lock'),
  receiverCount: $('receiver-count'),
  pendingList: $('pending-list'),
  receiverList: $('receiver-list'),
  receiverEmpty: $('receiver-empty'),

  dropzone: $('dropzone'),
  btnPickFiles: $('btn-pick-files'),
  btnPickFolder: $('btn-pick-folder'),
  fileInput: $('file-input'),
  folderInput: $('folder-input'),
  dropNote: $('drop-note'),

  packageSummary: $('package-summary'),
  packageList: $('package-list'),
  packageEmpty: $('package-empty'),
  jobSummary: $('job-summary'),
  jobList: $('job-list'),
  jobEmpty: $('job-empty'),
  sendSummary: $('send-summary'),
  btnSendSelected: $('btn-send-selected'),

  btnReceiverBack: $('btn-receiver-back'),
  receiverSignal: $('receiver-signal'),
  joinPanel: $('join-panel'),
  codeInput: $('code-input'),
  receiverName: $('receiver-name'),
  btnConnect: $('btn-connect'),
  receiverStatus: $('receiver-status'),
  receiverAuthBadge: $('receiver-auth-badge'),
  receiverRoom: $('receiver-room'),
  receiverRoomCode: $('receiver-room-code'),
  receiverRoomName: $('receiver-room-name'),
  receiverRoomLock: $('receiver-room-lock'),
  receiverRoomStatus: $('receiver-room-status'),
  btnEditName: $('btn-edit-name'),
  nameEditor: $('name-editor'),
  receiverRoomNameInput: $('receiver-room-name-input'),
  btnCancelName: $('btn-cancel-name'),
  btnReceiverLeave: $('btn-receiver-leave'),
  receiverWaiting: $('receiver-waiting'),
  offerPanel: $('offer-panel'),
  offerName: $('offer-name'),
  offerSize: $('offer-size'),
  offerMeta: $('offer-meta'),
  offerHint: $('offer-hint'),
  btnAcceptDisk: $('btn-accept-disk'),
  btnAcceptOpfs: $('btn-accept-opfs'),
  btnAcceptMemory: $('btn-accept-memory'),
  btnDeclineOffer: $('btn-decline-offer'),

  receiverTransfer: $('receiver-transfer'),
  rtRole: $('rt-role'),
  rtName: $('rt-name'),
  rtBadge: $('rt-badge'),
  rtProgress: $('rt-progress'),
  rtPercent: $('rt-percent'),
  rtBytes: $('rt-bytes'),
  rtStatus: $('rt-status'),
  rtSpeed: $('rt-speed'),
  rtEta: $('rt-eta'),
  rtRemaining: $('rt-remaining'),
  rtHint: $('rt-hint'),
  btnCancelReceive: $('btn-cancel-receive'),
  rtDownload: $('rt-download'),

  receivedSummary: $('received-summary'),
  receivedList: $('received-list'),
  receivedEmpty: $('received-empty'),

  qrDialog: $('qr-dialog'),
  qrContainer: $('qr-container'),
  qrCode: $('qr-code'),
  qrLink: $('qr-link'),
  btnCloseQr: $('btn-close-qr'),
  btnCopyQrLink: $('btn-copy-qr-link'),
  btnShareLink: $('btn-share-link'),
};

const state = {
  view: 'landing',
  role: null,
  phase: 'idle',
  code: null,
  key: null,
  inviteCode: null,
  inviteKey: null,
  room: null,
  link: null,
  packages: [],
  receivers: [],
  jobs: [],
  activeJobs: 0,
  selectedPackageIds: new Set(),
  selectedReceiverTokens: new Set(),
  receiverSelectionTouched: new Set(),
  buildChain: Promise.resolve(),
  buildGeneration: 0,
  currentOffer: null,
  currentTransfer: null,
  receiveSpeed: new SpeedMeter(),
  receiveProgress: null,
  resumeInfo: null,
  interruptPromise: null,
  receivedItems: [],
  downloadUrl: null,
  alertTimer: null,
  alertAction: null,
  alertKey: null,
  copyTimer: null,
  jobsFrame: null,
  transferFrame: null,
  qrOpen: false,
  receiveCapabilities: null,
};

/* ------------------------------------------------------------------ */
/* UI helpers                                                         */
/* ------------------------------------------------------------------ */

function showView(name) {
  for (const [key, element] of Object.entries(dom.views)) {
    element.hidden = key !== name;
  }
  state.view = name;
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function setSignal(element, tone, text) {
  element.dataset.tone = tone;
  const label = element.querySelector('span:last-child');
  if (label) label.textContent = text;
}

function setStatus(element, tone, text) {
  element.dataset.tone = tone;
  const label = element.querySelector('.status-text');
  if (label) label.textContent = text;
}

function setBadge(element, text, variant = '') {
  element.textContent = text;
  element.className = `badge${variant ? ` badge-${variant}` : ''}`;
}

function showAlert(
  message,
  { tone = 'error', actionLabel = '', onAction = null, autoHideMs = 0, key = null } = {},
) {
  clearTimeout(state.alertTimer);
  state.alertTimer = null;
  state.alertKey = key;
  state.alertAction = onAction;
  dom.alert.dataset.tone = tone;
  dom.alert.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  dom.alert.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
  dom.alertMessage.textContent = message;
  dom.alert.hidden = false;
  if (actionLabel && onAction) {
    dom.alertAction.textContent = actionLabel;
    dom.alertAction.hidden = false;
  } else {
    dom.alertAction.hidden = true;
    dom.alertAction.textContent = '';
  }
  if (autoHideMs > 0) {
    state.alertTimer = setTimeout(() => hideAlert(key), autoHideMs);
  }
}

function announce(message) {
  if (!dom.announcer || !message) return;
  dom.announcer.textContent = '';
  // A separate task makes sure repeated messages are announced again.
  setTimeout(() => {
    dom.announcer.textContent = message;
  }, 30);
}

function hideAlert(key = null) {
  if (key && state.alertKey !== key) return;
  clearTimeout(state.alertTimer);
  state.alertTimer = null;
  state.alertKey = null;
  state.alertAction = null;
  dom.alert.hidden = true;
  dom.alertAction.hidden = true;
  dom.alertAction.textContent = '';
}

function copyText(text) {
  return new Promise((resolve) => {
    if (navigator.clipboard?.writeText) {
      Promise.race([
        navigator.clipboard.writeText(text),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Clipboard timeout.')), 900)),
      ])
        .then(() => resolve(true))
        .catch(() => resolve(fallbackCopy(text)));
      return;
    }
    resolve(fallbackCopy(text));
  });
}

function fallbackCopy(text) {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyAndPulse(button, text, label = 'Copied') {
  const ok = await copyText(text);
  if (!ok) {
    showAlert('Could not copy automatically. Select the text and copy it manually.', { tone: 'info', autoHideMs: 4000 });
    return false;
  }
  const original = button.textContent;
  button.textContent = label;
  button.disabled = true;
  setTimeout(() => {
    button.textContent = original;
    button.disabled = false;
  }, 1400);
  return true;
}

function makeEl(tag, className = '', text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function formatPackageKind(packageInfo) {
  if (packageInfo.isZip) return 'ZIP';
  const kind = getFileKind(packageInfo.name);
  return kind === 'file' ? 'FILE' : kind.toUpperCase();
}

/* ------------------------------------------------------------------ */
/* Sender rendering                                                   */
/* ------------------------------------------------------------------ */

function findReceiver(token) {
  return state.receivers.find((receiver) => receiver.token === token) || null;
}

function findPackage(id) {
  return state.packages.find((packageInfo) => packageInfo.id === id) || null;
}

function findJob(id) {
  return state.jobs.find((job) => job.id === id) || null;
}

function receiverCapabilityLabel(receiver) {
  const capabilities = receiver.capabilities || {};
  const limit = formatBytes(capabilities.maxBytes ?? APP_CONFIG.memoryFallbackLimit);
  if (capabilities.disk) return `Save to disk · ${limit}`;
  if (capabilities.opfs) return `Browser storage · ${limit}`;
  return `Browser memory · ${limit}`;
}

function updateReceiver(snapshot) {
  const index = state.receivers.findIndex((receiver) => receiver.token === snapshot.token);
  if (index >= 0) state.receivers[index] = { ...state.receivers[index], ...snapshot };
  else state.receivers.push({ ...snapshot });
}

function removeReceiver(token) {
  state.receivers = state.receivers.filter((receiver) => receiver.token !== token);
  state.selectedReceiverTokens.delete(token);
  state.receiverSelectionTouched.delete(token);
}

function renderSender() {
  if (!dom.senderCode) return;
  const code = state.code || '------';
  dom.senderCode.textContent = code;
  dom.btnCopyCode.disabled = !state.code;
  dom.btnCopyLink.disabled = !state.code;
  dom.btnShowQr.disabled = !state.code;
  const approved = state.receivers.filter((receiver) => receiver.status === 'approved');
  const pending = state.receivers.filter((receiver) => receiver.status === 'pending');
  dom.receiverCount.textContent = `${state.receivers.length} / ${APP_CONFIG.maxReceivers}`;
  dom.btnLock.textContent = state.room?.locked ? 'Room locked' : 'Lock room';
  dom.btnLock.setAttribute('aria-pressed', String(Boolean(state.room?.locked)));
  renderPending(pending);
  renderReceiverList(approved, state.receivers.filter((receiver) => receiver.status === 'disconnected'));
  renderPackages();
  renderJobs();
  updateSendButton();
}

function renderPending(pending) {
  dom.pendingList.replaceChildren();
  dom.pendingList.hidden = pending.length === 0;
  for (const receiver of pending) {
    const row = makeEl('div', 'pending-row');
    const copy = makeEl('div', 'pending-copy');
    copy.append(
      makeEl('strong', '', receiver.name),
      makeEl('small', '', receiver.authenticated ? 'Private-key join' : 'Wants to join'),
    );
    const actions = makeEl('div', 'pending-actions');
    const approve = makeEl('button', 'btn btn-primary btn-small', 'Approve');
    approve.type = 'button';
    approve.dataset.approve = receiver.token;
    const decline = makeEl('button', 'btn btn-small', 'Decline');
    decline.type = 'button';
    decline.dataset.decline = receiver.token;
    actions.append(approve, decline);
    row.append(copy, actions);
    dom.pendingList.append(row);
  }
}

function renderReceiverList(approved, disconnected) {
  dom.receiverList.replaceChildren();
  const all = [...approved, ...disconnected];
  dom.receiverEmpty.hidden = all.length > 0 || !dom.pendingList.hidden;
  for (const receiver of all) {
    const row = makeEl('div', `receiver-row${receiver.status === 'disconnected' ? ' is-disconnected' : ''}`);
    const selectLabel = makeEl('label', 'receiver-select');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selectedReceiverTokens.has(receiver.token);
    checkbox.disabled = receiver.status !== 'approved';
    checkbox.dataset.receiverSelect = receiver.token;
    checkbox.setAttribute('aria-label', `Select ${receiver.name}`);
    selectLabel.append(checkbox);

    const avatar = makeEl('span', 'receiver-avatar', getInitials(receiver.name));
    const main = makeEl('div', 'receiver-main');
    main.append(
      makeEl('span', 'receiver-name', receiver.name),
      makeEl(
        'span',
        'receiver-sub',
        receiver.status === 'disconnected'
          ? 'Reconnecting…'
          : receiverCapabilityLabel(receiver),
      ),
    );
    const remove = makeEl('button', 'icon-btn receiver-remove', '×');
    remove.type = 'button';
    remove.dataset.removeReceiver = receiver.token;
    remove.setAttribute('aria-label', `Remove ${receiver.name}`);
    remove.title = 'Remove receiver';
    row.append(selectLabel, avatar, main, remove);
    dom.receiverList.append(row);
  }
}

function renderPackages() {
  dom.packageList.replaceChildren();
  dom.packageEmpty.hidden = state.packages.length > 0;
  const ready = state.packages.filter((packageInfo) => packageInfo.status === 'ready');
  const preparing = state.packages.filter((packageInfo) => packageInfo.status === 'preparing');
  dom.packageSummary.textContent = preparing.length
    ? `${ready.length} ready · ${preparing.length} preparing`
    : `${ready.length} ready`;

  for (const packageInfo of state.packages) {
    const row = makeEl('div', `package-row is-${packageInfo.status}`);
    if (packageInfo.status === 'ready') {
      const label = makeEl('label', 'package-select');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.selectedPackageIds.has(packageInfo.id);
      checkbox.dataset.packageSelect = packageInfo.id;
      checkbox.setAttribute('aria-label', `Select ${packageInfo.name}`);
      label.append(checkbox);
      row.append(label);
    }

    const icon = makeEl('span', 'package-icon', formatPackageKind(packageInfo));
    const main = makeEl('div', 'package-main');
    main.append(makeEl('span', 'package-name', packageInfo.name));
    const meta = [];
    meta.push(formatBytes(packageInfo.size || 0));
    if (packageInfo.isZip) meta.push(`${packageInfo.fileCount || 0} files`);
    if (packageInfo.status === 'preparing') meta.push('Preparing ZIP…');
    if (packageInfo.status === 'error') meta.push('Build failed');
    main.append(makeEl('span', 'package-meta', meta.join(' · ')));

    if (packageInfo.status === 'preparing') {
      const progress = document.createElement('progress');
      progress.className = 'package-progress';
      progress.max = 100;
      progress.value = Math.round((packageInfo.progress || 0) * 100);
      main.append(progress);
    }
    if (packageInfo.status === 'error') {
      main.append(makeEl('span', 'package-meta', packageInfo.error || 'Could not build this package.'));
    }
    row.append(icon, main);

    const actions = makeEl('div', 'package-actions');
    const remove = makeEl('button', 'icon-btn package-remove', '×');
    remove.type = 'button';
    remove.dataset.removePackage = packageInfo.id;
    remove.setAttribute('aria-label', `Remove ${packageInfo.name}`);
    remove.title = 'Remove package';
    remove.disabled = packageInfo.status === 'preparing';
    actions.append(remove);
    row.append(actions);
    dom.packageList.append(row);
  }
}

function renderJobs() {
  dom.jobList.replaceChildren();
  dom.jobEmpty.hidden = state.jobs.length > 0;
  const active = state.jobs.filter((job) => ['offering', 'transferring', 'confirming'].includes(job.status)).length;
  const queued = state.jobs.filter((job) => job.status === 'queued').length;
  const done = state.jobs.filter((job) => job.status === 'done').length;
  dom.jobSummary.textContent = state.jobs.length
    ? `${active} active · ${queued} queued · ${done} done`
    : 'Idle';

  for (const job of state.jobs) {
    const packageInfo = findPackage(job.packageId);
    const receiver = findReceiver(job.receiverToken);
    const row = makeEl(
      'div',
      `job-row${job.status === 'done' ? ' is-done' : ''}${job.status === 'failed' ? ' is-error' : ''}`,
    );
    const top = makeEl('div', 'job-top');
    const copy = makeEl('div', 'job-copy');
    copy.append(
      makeEl('span', 'job-title', `${packageInfo?.name || 'Package'} → ${receiver?.name || job.receiverName || 'Receiver'}`),
      makeEl('span', 'job-sub', jobSubLabel(job)),
    );
    const badge = makeEl('span', `badge job-status ${jobBadgeClass(job.status)}`, jobBadgeLabel(job.status));
    top.append(copy, badge);

    const progress = document.createElement('progress');
    progress.className = 'progress';
    progress.max = 100;
    const percent = job.size > 0 ? clamp((job.acked / job.size) * 100, 0, 100) : job.status === 'done' ? 100 : 0;
    progress.value = percent;
    const bottom = makeEl('div', 'job-bottom');
    const metrics = makeEl(
      'span',
      'job-metrics',
      `${formatPercent(percent)} · ${formatBytes(job.acked)} / ${formatBytes(job.size)}${job.speed && job.status === 'transferring' ? ` · ${formatSpeed(job.speed.getSpeed())}` : ''}`,
    );
    const actions = makeEl('div', 'job-actions');
    if (['queued', 'offering', 'transferring', 'confirming', 'interrupted'].includes(job.status)) {
      const cancel = makeEl('button', 'btn btn-small btn-quiet', 'Cancel');
      cancel.type = 'button';
      cancel.dataset.cancelJob = job.id;
      actions.append(cancel);
    }
    if (['failed', 'interrupted', 'canceled'].includes(job.status)) {
      const retry = makeEl('button', 'btn btn-small', 'Retry');
      retry.type = 'button';
      retry.dataset.retryJob = job.id;
      actions.append(retry);
    }
    bottom.append(metrics, actions);
    row.append(top, progress, bottom);
    if (job.error) {
      const hint = makeEl('p', 'hint', job.error);
      hint.dataset.tone = job.status === 'failed' ? 'error' : '';
      row.append(hint);
    }
    dom.jobList.append(row);
  }
}

function jobBadgeLabel(status) {
  return {
    queued: 'Queued',
    offering: 'Offer',
    transferring: 'Sending',
    confirming: 'Confirm',
    interrupted: 'Paused',
    done: 'Done',
    failed: 'Failed',
    canceled: 'Canceled',
  }[status] || status;
}

function jobBadgeClass(status) {
  if (status === 'done') return 'badge-ok';
  if (status === 'failed') return 'badge-danger';
  if (status === 'interrupted' || status === 'canceled') return 'badge-warn';
  if (status === 'transferring') return 'badge-accent';
  return '';
}

function jobSubLabel(job) {
  const packageInfo = findPackage(job.packageId);
  if (job.status === 'queued') return 'Waiting for a transfer slot';
  if (job.status === 'offering') return 'Waiting for the receiver to accept';
  if (job.status === 'transferring') return `Sending ${formatPercent(job.size ? (job.acked / job.size) * 100 : 0)}`;
  if (job.status === 'confirming') return 'Waiting for final confirmation';
  if (job.status === 'interrupted') return 'Connection lost — waiting to resume';
  if (job.status === 'done') return packageInfo ? `Delivered · ${formatBytes(packageInfo.size)}` : 'Delivered';
  if (job.status === 'failed') return 'Transfer failed';
  if (job.status === 'canceled') return 'Canceled';
  return '';
}

function scheduleJobsRender() {
  if (state.jobsFrame) return;
  state.jobsFrame = requestAnimationFrame(() => {
    state.jobsFrame = null;
    renderJobs();
  });
}

function updateSendButton() {
  const packages = state.packages.filter(
    (packageInfo) => packageInfo.status === 'ready' && state.selectedPackageIds.has(packageInfo.id),
  );
  const receivers = state.receivers.filter(
    (receiver) =>
      receiver.status === 'approved' &&
      receiver.connected &&
      state.selectedReceiverTokens.has(receiver.token),
  );
  const count = packages.length * receivers.length;
  dom.btnSendSelected.disabled = count === 0;
  dom.sendSummary.textContent = count
    ? `${packages.length} package${packages.length === 1 ? '' : 's'} to ${receivers.length} receiver${receivers.length === 1 ? '' : 's'}`
    : 'Select packages and receivers';
}

/* ------------------------------------------------------------------ */
/* Sender flow                                                        */
/* ------------------------------------------------------------------ */

function makeSenderHandlers(room) {
  return {
    onSignaling(status) {
      if (state.room !== room) return;
      if (status === 'online') {
        setSignal(dom.senderSignal, 'ok', 'Room live');
        hideAlert('signaling');
      } else if (status === 'offline') {
        setSignal(dom.senderSignal, 'warn', 'Signaling offline');
        showAlert('Signaling server disconnected. Existing transfers can continue.', {
          tone: 'warning',
          key: 'signaling',
        });
      } else if (status === 'closed') {
        setSignal(dom.senderSignal, 'error', 'Room closed');
      }
    },
    onRelayStatus(status) {
      if (state.room !== room) return;
      state.relayStatus = status;
      if (status.error) {
        showAlert(`Relay unavailable: ${status.error} Direct connections may fail on restrictive networks.`, {
          tone: 'warning',
          key: 'turn',
          autoHideMs: 9000,
        });
      }
    },
    onReceiverPending(snapshot) {
      if (state.room !== room) return;
      updateReceiver(snapshot);
      renderSender();
    },
    onReceiverApproved(snapshot, resume) {
      if (state.room !== room) return;
      updateReceiver(snapshot);
      if (!state.receiverSelectionTouched.has(snapshot.token)) {
        state.selectedReceiverTokens.add(snapshot.token);
      }
      if (resume?.jobId) {
        handleResumeRequest(snapshot.token, resume);
      }
      renderSender();
    },
    onReceiverRenamed(snapshot) {
      if (state.room !== room) return;
      const previous = findReceiver(snapshot.token)?.name;
      updateReceiver(snapshot);
      renderSender();
      if (previous && previous !== snapshot.name) {
        announce(`${previous} is now ${snapshot.name}.`);
      }
    },
    onReceiverDisconnected(snapshot) {
      if (state.room !== room) return;
      updateReceiver(snapshot);
      handleReceiverDisconnected(snapshot.token);
      renderSender();
    },
    onReceiverRemoved(token, reason) {
      if (state.room !== room) return;
      removeReceiver(token);
      for (const job of state.jobs) {
        if (job.receiverToken === token && !['done', 'failed', 'canceled'].includes(job.status)) {
          cancelJob(job, { notify: false, reason });
        }
      }
      if (reason) showAlert(reason, { tone: 'info', autoHideMs: 4000 });
      renderSender();
    },
    onLockChanged(locked) {
      if (state.room !== room) return;
      renderSender();
      showAlert(
        locked
          ? 'Room locked. New receivers cannot join until you unlock it.'
          : 'Room unlocked. New receivers can join again.',
        { tone: locked ? 'warning' : 'ok', autoHideMs: 4000, key: 'room-lock' },
      );
      announce(locked ? 'Room locked.' : 'Room unlocked.');
    },
    onData(token, data) {
      if (state.room !== room) return;
      handleSenderData(token, data);
    },
    onError(error) {
      if (state.room !== room) return;
      showAlert(error.message || 'The room reported an error.', { tone: 'error' });
    },
  };
}

async function startSenderFlow() {
  if (state.role === 'sender' && state.room) {
    showView('sender');
    return;
  }
  resetReceiverFlow({ toLanding: false });
  state.role = 'sender';
  state.phase = 'starting';
  state.packages = [];
  state.receivers = [];
  state.jobs = [];
  state.activeJobs = 0;
  state.selectedPackageIds.clear();
  state.selectedReceiverTokens.clear();
  state.receiverSelectionTouched.clear();
  state.buildGeneration += 1;
  showView('sender');
  renderSender();
  setSignal(dom.senderSignal, 'busy', 'Connecting…');
  dom.senderCode.textContent = '------';

  if (canUseOpfs()) {
    void cleanupOpfs();
  } else {
    dom.dropNote.textContent = 'Folder ZIPs need browser storage. Single files still work.';
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = generateCode();
    const key = generateSecret();
    const room = new SenderRoom({ code, key, handlers: {} });
    room.handlers = makeSenderHandlers(room);
    state.room = room;
    try {
      await room.start();
      if (state.room !== room) return;
      state.code = code;
      state.key = key;
      state.phase = 'waiting';
      state.inviteCode = code;
      state.inviteKey = key;
      setSignal(dom.senderSignal, 'ok', 'Room live');
      renderSender();
      return;
    } catch (error) {
      room.destroy();
      if (state.room === room) state.room = null;
      if (error.code === 'unavailable-id' && attempt < 2) continue;
      state.phase = 'error';
      setSignal(dom.senderSignal, 'error', 'Could not start');
      showAlert(error.message || 'Could not start the room.', {
        tone: 'error',
        actionLabel: 'Try again',
        onAction: () => void startSenderFlow(),
      });
      return;
    }
  }
}

function updateLock() {
  if (!state.room) return;
  state.room.setLocked(!state.room.locked);
  renderSender();
}

function showQr() {
  if (!state.code || !state.key) return;
  const url = buildJoinUrl(state.code, state.key);
  dom.qrCode.textContent = state.code;
  dom.qrLink.value = url;
  dom.qrContainer.replaceChildren();
  try {
    if (typeof window.qrcode === 'function') {
      const qr = window.qrcode(0, APP_CONFIG.qrErrorCorrection);
      qr.addData(url);
      qr.make();
      dom.qrContainer.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    } else {
      dom.qrContainer.append(makeEl('p', 'fine', 'QR library failed to load. Use the link below.'));
    }
  } catch {
    dom.qrContainer.append(makeEl('p', 'fine', 'Could not render the QR. Use the link below.'));
  }
  dom.btnShareLink.hidden = typeof navigator.share !== 'function';
  if (typeof dom.qrDialog.showModal === 'function') {
    if (!dom.qrDialog.open) dom.qrDialog.showModal();
  } else {
    dom.qrDialog.setAttribute('open', '');
  }
  setCursorSuppressed(true);
  state.qrOpen = true;
}

function closeQr() {
  state.qrOpen = false;
  setCursorSuppressed(false);
  if (typeof dom.qrDialog.close === 'function') dom.qrDialog.close();
  else dom.qrDialog.removeAttribute('open');
}

async function shareQrLink() {
  if (!state.code || !state.key) return;
  const url = buildJoinUrl(state.code, state.key);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: 'P2P Drop',
        text: `Join my P2P Drop room ${state.code}`,
        url,
      });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  await copyAndPulse(dom.btnCopyQrLink, url, 'Copied');
}

/* ------------------------------------------------------------------ */
/* Packages                                                           */
/* ------------------------------------------------------------------ */

function addPackageFromSelection(selection) {
  if (!selection.files.length && !selection.emptyDirs.length) {
    showAlert('That selection was empty.', { tone: 'info', autoHideMs: 3500 });
    return;
  }
  const generation = state.buildGeneration;
  const rawSingle =
    selection.files.length === 1 &&
    !selection.hasFolder &&
    selection.emptyDirs.length === 0;

  if (rawSingle) {
    const entry = selection.files[0];
    if (entry.file.size > APP_CONFIG.maxFileSize) {
      showAlert(`Single packages are limited to ${formatBytes(APP_CONFIG.maxFileSize)}.`, { tone: 'error' });
      return;
    }
    const packageInfo = {
      id: createId(),
      name: sanitizeFileName(entry.file.name),
      mime: entry.file.type || 'application/octet-stream',
      size: entry.file.size,
      file: entry.file,
      isZip: false,
      fileCount: 1,
      sourceBytes: entry.file.size,
      status: 'ready',
      progress: 1,
      opfsName: null,
    };
    state.packages.push(packageInfo);
    state.selectedPackageIds.add(packageInfo.id);
    renderSender();
    if (selection.warnings.length) {
      showAlert(`Skipped ${selection.warnings.length} unreadable item(s).`, { tone: 'info', autoHideMs: 4000 });
    }
    return;
  }

  const root = packageRootName(selection);
  const placeholder = {
    id: createId(),
    name: `${sanitizeFileName(root.replace(/\.zip$/i, ''))}.zip`,
    mime: 'application/zip',
    size: 0,
    file: null,
    isZip: true,
    fileCount: selection.files.length,
    sourceBytes: selection.totalBytes,
    status: 'preparing',
    progress: 0,
    opfsName: null,
    error: null,
  };
  state.packages.push(placeholder);
  renderSender();

  state.buildChain = state.buildChain
    .then(async () => {
      if (state.buildGeneration !== generation) return;
      const built = await buildZipPackage({
        files: selection.files,
        emptyDirs: selection.emptyDirs,
        name: root.replace(/\.zip$/i, ''),
        onProgress: ({ readBytes, totalBytes }) => {
          if (state.buildGeneration !== generation) return;
          const index = state.packages.findIndex((packageInfo) => packageInfo.id === placeholder.id);
          if (index < 0) return;
          state.packages[index].progress = totalBytes > 0 ? minRatio(readBytes / totalBytes) : 1;
          renderPackages();
        },
      });
      if (state.buildGeneration !== generation) {
        await removeOpfsFile(built.opfsName);
        return;
      }
      const index = state.packages.findIndex((packageInfo) => packageInfo.id === placeholder.id);
      if (index < 0) {
        await removeOpfsFile(built.opfsName);
        return;
      }
      const packageInfo = {
        ...built,
        id: placeholder.id,
        status: 'ready',
        progress: 1,
      };
      state.packages[index] = packageInfo;
      state.selectedPackageIds.add(packageInfo.id);
      renderSender();
      if (selection.warnings.length) {
        showAlert(`Skipped ${selection.warnings.length} unreadable item(s).`, { tone: 'info', autoHideMs: 4000 });
      }
    })
    .catch((error) => {
      if (state.buildGeneration !== generation) return;
      const index = state.packages.findIndex((packageInfo) => packageInfo.id === placeholder.id);
      if (index >= 0) {
        state.packages[index] = {
          ...state.packages[index],
          status: 'error',
          error: error instanceof PackageError ? error.message : error?.message || 'Could not build the ZIP.',
        };
        renderSender();
      }
      showAlert(error?.message || 'Could not build the ZIP package.', { tone: 'error' });
    });
}

function minRatio(value) {
  return Math.max(0, Math.min(1, value));
}

async function removePackage(packageInfo) {
  const active = state.jobs.some(
    (job) =>
      job.packageId === packageInfo.id &&
      ['queued', 'offering', 'transferring', 'confirming', 'interrupted'].includes(job.status),
  );
  if (active) {
    showAlert('Cancel or finish this package\'s transfers before removing it.', { tone: 'warning' });
    return;
  }
  state.packages = state.packages.filter((item) => item.id !== packageInfo.id);
  state.selectedPackageIds.delete(packageInfo.id);
  state.jobs = state.jobs.filter((job) => job.packageId !== packageInfo.id);
  if (packageInfo.opfsName) await removeOpfsFile(packageInfo.opfsName);
  renderSender();
}

/* ------------------------------------------------------------------ */
/* Sender jobs                                                        */
/* ------------------------------------------------------------------ */

function handleReceiverDisconnected(token) {
  for (const job of state.jobs) {
    if (job.receiverToken !== token) continue;
    if (job.status === 'transferring') {
      markJobInterrupted(job, 'Connection lost — waiting for the receiver to reconnect.');
    } else if (job.status === 'offering') {
      clearTimeout(job.offerTimer);
      job.offerTimer = null;
      job.status = 'interrupted';
      job.offset = 0;
      job.error = 'Receiver disconnected before accepting.';
      state.activeJobs = Math.max(0, state.activeJobs - 1);
    } else if (job.status === 'confirming') {
      clearTimeout(job.completeTimer);
      job.completeTimer = null;
      job.status = 'failed';
      job.error = 'Receiver disconnected before confirming the transfer.';
      state.activeJobs = Math.max(0, state.activeJobs - 1);
    }
  }
  scheduleJobsRender();
  pumpJobs();
}

function handleResumeRequest(token, resume) {
  const job = state.jobs.find(
    (item) =>
      item.id === resume.jobId &&
      item.receiverToken === token &&
      !['done', 'failed', 'canceled'].includes(item.status),
  );
  if (!job) return;
  if (['offering', 'transferring', 'confirming'].includes(job.status)) {
    clearTimeout(job.offerTimer);
    clearTimeout(job.completeTimer);
    job.offerTimer = null;
    job.completeTimer = null;
    job.abortController?.abort();
    job.abortController = null;
    state.activeJobs = Math.max(0, state.activeJobs - 1);
  }
  const offset = clamp(resume.written, 0, job.size);
  job.offset = offset;
  job.acked = offset;
  job.durable = offset;
  job.sent = offset;
  job.resumeOffset = offset;
  job.status = 'queued';
  job.error = null;
  job.speed.reset();
  job.speed.add(offset);
  scheduleJobsRender();
  pumpJobs();
}

function pumpJobs() {
  if (!state.room || state.role !== 'sender') return;
  let changed = false;
  for (const job of state.jobs) {
    if (state.activeJobs >= APP_CONFIG.maxActiveTransfers) break;
    if (job.status !== 'queued') continue;
    const receiver = findReceiver(job.receiverToken);
    if (!receiver || receiver.status !== 'approved' || !receiver.connected) continue;
    const receiverBusy = state.jobs.some(
      (other) =>
        other !== job &&
        other.receiverToken === job.receiverToken &&
        ['offering', 'transferring', 'confirming', 'interrupted'].includes(other.status),
    );
    if (receiverBusy) continue;
    startJob(job);
    changed = true;
  }
  if (changed) renderSender();
}

function startJob(job) {
  const packageInfo = findPackage(job.packageId);
  const receiver = findReceiver(job.receiverToken);
  if (!packageInfo || packageInfo.status !== 'ready' || !receiver) {
    failJob(job, 'The package or receiver is no longer available.');
    return;
  }
  state.activeJobs += 1;
  if (job.resumeOffset != null) {
    job.status = 'transferring';
    job.offset = job.resumeOffset;
    job.resumeOffset = null;
    void runTransfer(job, job.offset);
    return;
  }
  job.status = 'offering';
  job.error = null;
  scheduleJobsRender();
  try {
    state.room.sendControl(receiver.token, {
      v: PROTOCOL_VERSION,
      type: 'offer',
      jobId: job.id,
      packageId: packageInfo.id,
      name: packageInfo.name,
      size: packageInfo.size,
      mime: packageInfo.mime,
      isZip: packageInfo.isZip,
      fileCount: packageInfo.fileCount,
    });
    job.offerTimer = setTimeout(() => {
      if (job.status !== 'offering') return;
      failJob(job, 'The receiver did not respond to the offer.');
    }, APP_CONFIG.offerTimeoutMs);
  } catch (error) {
    failJob(job, error.message || 'Could not offer the package.');
  }
}

function handleSenderData(token, data) {
  const message = parseControl(data);
  if (!message) return;
  const job = message.jobId ? findJob(message.jobId) : null;
  if (!job || job.receiverToken !== token) return;

  if (message.type === 'accept') {
    if (job.status !== 'offering') return;
    clearTimeout(job.offerTimer);
    job.offerTimer = null;
    const offset = Number(message.offset);
    job.offset = Number.isSafeInteger(offset) ? clamp(offset, 0, job.size) : 0;
    job.acked = job.offset;
    job.durable = job.offset;
    job.sent = job.offset;
    job.speed.reset();
    job.speed.add(job.offset);
    job.status = 'transferring';
    job.error = null;
    scheduleJobsRender();
    void runTransfer(job, job.offset);
    return;
  }

  if (message.type === 'ack') {
    if (job.status !== 'transferring' && job.status !== 'confirming') return;
    const received = Number(message.received);
    const written = Number(message.written);
    if (Number.isFinite(received)) {
      const next = clamp(Math.floor(received), 0, job.size);
      if (next >= job.acked) {
        job.acked = next;
        job.speed.add(next);
      }
    }
    if (Number.isFinite(written)) {
      const nextWritten = clamp(Math.floor(written), 0, job.size);
      if (nextWritten >= job.durable) job.durable = nextWritten;
    }
    scheduleJobsRender();
    return;
  }

  if (message.type === 'complete') {
    const received = Number(message.received);
    if (Number.isFinite(received) && received < job.size) {
      failJob(job, 'The receiver confirmed an incomplete transfer.');
      return;
    }
    completeJob(job);
    return;
  }

  if (message.type === 'error') {
    failJob(job, String(message.message || 'The receiver reported an error.').slice(0, 300));
    return;
  }

  if (message.type === 'cancel') {
    cancelJob(job, { notify: false, reason: String(message.reason || 'The receiver canceled the transfer.') });
    return;
  }

  if (message.type === 'decline') {
    failJob(job, String(message.message || 'The receiver declined the package.').slice(0, 300));
  }
}

async function runTransfer(job, offset) {
  const packageInfo = findPackage(job.packageId);
  const receiver = findReceiver(job.receiverToken);
  if (!packageInfo || !receiver) {
    failJob(job, 'The package or receiver is no longer available.');
    return;
  }
  const dc = state.room?.getDataChannel(job.receiverToken);
  if (!dc) {
    markJobInterrupted(job, 'Waiting for the receiver to reconnect.');
    return;
  }

  job.status = 'transferring';
  job.error = null;
  job.offset = offset;
  job.sent = offset;
  job.speed.reset();
  job.speed.add(offset);
  job.abortController = new AbortController();
  scheduleJobsRender();

  try {
    await sendFileFromOffset({
      dc,
      file: packageInfo.file,
      jobId: job.id,
      name: packageInfo.name,
      mime: packageInfo.mime,
      offset,
      signal: job.abortController.signal,
      onSent: (sent) => {
        job.sent = sent;
        scheduleJobsRender();
      },
    });
    if (job.status === 'canceled' || job.status === 'failed') return;
    job.status = 'confirming';
    job.offset = job.size;
    job.acked = Math.max(job.acked, job.size);
    job.speed.add(job.size);
    scheduleJobsRender();
    clearTimeout(job.completeTimer);
    job.completeTimer = setTimeout(() => {
      if (job.status !== 'confirming') return;
      failJob(job, 'The receiver did not confirm the package.');
    }, APP_CONFIG.completeTimeoutMs);
  } catch (error) {
    if (isAbortError(error)) return;
    if (['closed', 'not-open', 'channel-error', 'send-failed'].includes(error?.code)) {
      markJobInterrupted(job, 'Connection lost — waiting for the receiver to reconnect.');
      return;
    }
    failJob(job, error?.message || 'The transfer failed.');
  }
}

function completeJob(job) {
  if (job.status === 'done') return;
  if (!['transferring', 'confirming'].includes(job.status)) return;
  clearTimeout(job.offerTimer);
  clearTimeout(job.completeTimer);
  job.offerTimer = null;
  job.completeTimer = null;
  job.abortController = null;
  if (['offering', 'transferring', 'confirming'].includes(job.status)) {
    state.activeJobs = Math.max(0, state.activeJobs - 1);
  }
  job.status = 'done';
  job.acked = job.size;
  job.durable = job.size;
  job.sent = job.size;
  job.error = null;
  scheduleJobsRender();
  renderSender();
  pumpJobs();
}

function markJobInterrupted(job, message) {
  if (!['offering', 'transferring', 'confirming'].includes(job.status)) return;
  clearTimeout(job.offerTimer);
  clearTimeout(job.completeTimer);
  job.offerTimer = null;
  job.completeTimer = null;
  job.abortController?.abort();
  job.abortController = null;
  state.activeJobs = Math.max(0, state.activeJobs - 1);
  job.status = 'interrupted';
  job.offset = job.durable || job.acked || 0;
  job.error = message;
  scheduleJobsRender();
  renderSender();
  pumpJobs();
}

function failJob(job, message) {
  if (job.status === 'failed' || job.status === 'done') return;
  clearTimeout(job.offerTimer);
  clearTimeout(job.completeTimer);
  job.offerTimer = null;
  job.completeTimer = null;
  job.abortController?.abort();
  job.abortController = null;
  if (['offering', 'transferring', 'confirming'].includes(job.status)) {
    state.activeJobs = Math.max(0, state.activeJobs - 1);
  }
  job.status = 'failed';
  job.error = String(message || 'Transfer failed.').slice(0, 300);
  scheduleJobsRender();
  showAlert(job.error, { tone: 'error' });
  renderSender();
  pumpJobs();
}

function cancelJob(job, { notify = true, reason = 'The sender canceled the transfer.' } = {}) {
  if (job.status === 'done' || job.status === 'canceled') return;
  clearTimeout(job.offerTimer);
  clearTimeout(job.completeTimer);
  job.offerTimer = null;
  job.completeTimer = null;
  job.abortController?.abort();
  job.abortController = null;
  if (['offering', 'transferring', 'confirming'].includes(job.status)) {
    state.activeJobs = Math.max(0, state.activeJobs - 1);
  }
  if (notify && state.room) {
    try {
      state.room.sendControl(job.receiverToken, {
        v: PROTOCOL_VERSION,
        type: 'cancel',
        jobId: job.id,
        reason,
      });
    } catch {
      // Receiver may already be gone.
    }
  }
  job.status = 'canceled';
  job.error = reason;
  scheduleJobsRender();
  renderSender();
  pumpJobs();
}

function retryJob(job) {
  if (!['failed', 'interrupted', 'canceled'].includes(job.status)) return;
  const packageInfo = findPackage(job.packageId);
  if (!packageInfo || packageInfo.status !== 'ready') {
    showAlert('This package is no longer available.', { tone: 'warning' });
    return;
  }
  job.status = 'queued';
  job.offset = 0;
  job.acked = 0;
  job.durable = 0;
  job.sent = 0;
  job.resumeOffset = null;
  job.error = null;
  job.speed.reset();
  scheduleJobsRender();
  renderSender();
  pumpJobs();
}

function sendSelected() {
  if (!state.room) return;
  const packages = state.packages.filter(
    (packageInfo) => packageInfo.status === 'ready' && state.selectedPackageIds.has(packageInfo.id),
  );
  const receivers = state.receivers.filter(
    (receiver) =>
      receiver.status === 'approved' &&
      receiver.connected &&
      state.selectedReceiverTokens.has(receiver.token),
  );
  if (!packages.length || !receivers.length) return;

  const skipped = [];
  let added = 0;
  for (const packageInfo of packages) {
    for (const receiver of receivers) {
      if (packageInfo.size > (receiver.capabilities?.maxBytes ?? APP_CONFIG.memoryFallbackLimit)) {
        skipped.push(`${receiver.name} can only accept ${formatBytes(receiver.capabilities?.maxBytes ?? APP_CONFIG.memoryFallbackLimit)}`);
        continue;
      }
      const duplicate = state.jobs.some(
        (job) =>
          job.packageId === packageInfo.id &&
          job.receiverToken === receiver.token &&
          !['failed', 'canceled'].includes(job.status),
      );
      if (duplicate) continue;
      state.jobs.push({
        id: createId(),
        packageId: packageInfo.id,
        receiverToken: receiver.token,
        receiverName: receiver.name,
        size: packageInfo.size,
        status: 'queued',
        offset: 0,
        resumeOffset: null,
        sent: 0,
        acked: 0,
        durable: 0,
        error: null,
        speed: new SpeedMeter(),
        abortController: null,
        offerTimer: null,
        completeTimer: null,
      });
      added += 1;
    }
  }

  state.selectedPackageIds.clear();
  renderSender();
  if (skipped.length) {
    showAlert(`${skipped.length} assignment(s) skipped: ${skipped[0]}`, { tone: 'warning', autoHideMs: 6000 });
  }
  if (added > 0) {
    showAlert(`Queued ${added} transfer${added === 1 ? '' : 's'}.`, { tone: 'info', autoHideMs: 3000 });
    pumpJobs();
  } else if (!skipped.length) {
    showAlert('Already sent to those receivers.', { tone: 'info', autoHideMs: 3000 });
  }
}

/* ------------------------------------------------------------------ */
/* Receiver flow                                                      */
/* ------------------------------------------------------------------ */

function clearReceiverState() {
  if (state.currentTransfer) {
    void state.currentTransfer.discard();
    state.currentTransfer = null;
  }
  state.currentOffer = null;
  state.resumeInfo = null;
  state.interruptPromise = null;
  state.receiveSpeed.reset();
  state.receiveProgress = null;
  for (const item of state.receivedItems) {
    if (item.url) URL.revokeObjectURL(item.url);
    if (item.opfsName) void removeOpfsFile(item.opfsName);
  }
  state.receivedItems = [];
  if (state.downloadUrl) {
    URL.revokeObjectURL(state.downloadUrl);
    state.downloadUrl = null;
  }
  renderReceivedItems();
}

function startReceiverFlow({ code = '', key = null, autoConnect = false } = {}) {
  if (state.role === 'sender') {
    resetSenderFlow({ toLanding: false });
  }
  if (state.role !== 'receiver' || !state.link) {
    clearReceiverState();
  }
  state.role = 'receiver';
  state.phase = 'idle';
  state.code = code || null;
  state.key = key || null;
  state.inviteCode = code || null;
  state.inviteKey = key || null;
  showView('receiver');
  if (canUseOpfs()) void cleanupOpfs();
  dom.joinPanel.hidden = false;
  dom.receiverRoom.hidden = true;
  dom.codeInput.disabled = false;
  dom.codeInput.value = code || '';
  dom.receiverName.disabled = false;
  dom.btnConnect.disabled = !isValidCode(code || '');
  setStatus(
    dom.receiverStatus,
    'idle',
    key ? 'Private invite detected. Joining…' : 'Enter the code from the sender, or scan their QR.',
  );
  setSignal(dom.receiverSignal, 'idle', 'Not connected');
  setBadge(
    dom.receiverAuthBadge,
    key ? 'Private key' : 'Approval required',
    key ? 'accent' : '',
  );
  updateConnectButton();
  if (code && autoConnect) {
    setTimeout(() => void connectReceiver(), 120);
  } else if (code) {
    dom.codeInput.focus();
  }
}

function updateConnectButton() {
  if (state.role !== 'receiver') return;
  const code = dom.codeInput.value.replace(/\D/g, '').slice(0, APP_CONFIG.codeLength);
  if (dom.codeInput.value !== code) dom.codeInput.value = code;
  dom.btnConnect.disabled = !isValidCode(code) || state.phase === 'joining' || state.phase === 'pending' || state.phase === 'approved';
}

async function connectReceiver() {
  if (state.role !== 'receiver') return;
  if (state.phase === 'joining' || state.phase === 'pending' || state.phase === 'approved') return;
  const code = dom.codeInput.value.trim();
  if (!isValidCode(code)) {
    dom.codeInput.setAttribute('aria-invalid', 'true');
    setStatus(dom.receiverStatus, 'error', `Enter the ${APP_CONFIG.codeLength}-digit code.`);
    dom.codeInput.focus();
    return;
  }
  dom.codeInput.setAttribute('aria-invalid', 'false');
  const key = state.inviteCode === code ? state.inviteKey : null;
  state.code = code;
  state.key = key;
  state.phase = 'joining';
  dom.codeInput.disabled = true;
  dom.receiverName.disabled = true;
  dom.btnConnect.disabled = true;
  setStatus(dom.receiverStatus, 'busy', 'Connecting to the room…');
  setSignal(dom.receiverSignal, 'busy', 'Connecting…');
  setBadge(dom.receiverAuthBadge, key ? 'Private key' : 'Approval required', key ? 'accent' : '');

  if (state.link) state.link.destroy();
  const link = new ReceiverLink({
    code,
    key,
    name: dom.receiverName.value,
    handlers: makeReceiverHandlers(() => link),
  });
  state.link = link;
  try {
    await link.start();
    if (state.link !== link) return;
    if (state.phase === 'joining') {
      state.phase = 'pending';
      setStatus(dom.receiverStatus, 'busy', 'Waiting for the sender to approve you…');
      setSignal(dom.receiverSignal, 'busy', 'Waiting for approval');
    }
  } catch (error) {
    if (state.link !== link) return;
    state.phase = 'idle';
    dom.codeInput.disabled = false;
    dom.receiverName.disabled = false;
    updateConnectButton();
    setStatus(dom.receiverStatus, 'error', error.message || 'Could not connect.');
    setSignal(dom.receiverSignal, 'error', 'Not connected');
    showAlert(error.message || 'Could not connect to the sender.', {
      tone: 'error',
      actionLabel: 'Try again',
      onAction: () => {
        state.phase = 'idle';
        void connectReceiver();
      },
    });
  }
}

function updateReceiverLock(locked) {
  dom.receiverRoomLock.hidden = !locked;
  if (locked) setBadge(dom.receiverRoomLock, 'Locked', 'warn');
}

function openNameEditor() {
  if (state.phase !== 'approved' || !state.link) return;
  dom.receiverRoomNameInput.value = dom.receiverRoomName.textContent;
  dom.nameEditor.hidden = false;
  dom.btnEditName.setAttribute('aria-expanded', 'true');
  dom.receiverRoomNameInput.focus();
  dom.receiverRoomNameInput.select();
}

function closeNameEditor({ returnFocus = false } = {}) {
  dom.nameEditor.hidden = true;
  dom.btnEditName.setAttribute('aria-expanded', 'false');
  if (returnFocus) dom.btnEditName.focus();
}

function saveReceiverName(event) {
  event.preventDefault();
  if (state.phase !== 'approved' || !state.link) {
    closeNameEditor({ returnFocus: true });
    return;
  }
  const name = state.link.setName(dom.receiverRoomNameInput.value);
  dom.receiverRoomName.textContent = name;
  dom.receiverRoomNameInput.value = name;
  dom.receiverName.value = name;
  closeNameEditor({ returnFocus: true });
  showAlert(`Your name is now “${name}”. The sender can see it.`, {
    tone: 'ok',
    autoHideMs: 3500,
    key: 'name',
  });
  announce(`Your name is now ${name}.`);
}

function makeReceiverHandlers(getLink) {
  return {
    onSignaling(status) {
      if (state.link !== getLink()) return;
      if (status === 'online') {
        setSignal(dom.receiverSignal, state.phase === 'approved' ? 'ok' : 'busy', state.phase === 'approved' ? 'Connected' : 'Signaling online');
        hideAlert('signaling');
      } else if (status === 'offline') {
        setSignal(dom.receiverSignal, 'warn', 'Signaling offline');
        showAlert('Signaling server disconnected. Reconnecting…', { tone: 'warning', key: 'signaling' });
      }
    },
    onRelayStatus(status) {
      if (state.link !== getLink()) return;
      state.relayStatus = status;
      if (status.error) {
        showAlert(`Relay unavailable: ${status.error} Direct connections may fail on restrictive networks.`, {
          tone: 'warning',
          key: 'turn',
          autoHideMs: 9000,
        });
      }
    },
    onStatus(status, info = {}) {
      if (state.link !== getLink()) return;
      if (status === 'reconnecting') {
        setSignal(dom.receiverSignal, 'warn', 'Reconnecting…');
        setStatus(dom.receiverStatus, 'warn', `Reconnecting${info.attempt ? ` (${info.attempt}/${APP_CONFIG.reconnectMaxAttempts})` : ''}…`);
        if (state.phase === 'approved') {
          setBadge(dom.receiverRoomStatus, 'Reconnecting', 'warn');
          if (state.currentTransfer) {
            dom.rtHint.hidden = false;
            dom.rtHint.dataset.tone = 'warn';
            dom.rtHint.textContent = 'Connection lost. Reconnecting and resuming from the last saved byte…';
            setBadge(dom.rtBadge, 'Paused', 'warn');
          }
        }
      } else if (status === 'error' && info.error) {
        setSignal(dom.receiverSignal, 'error', 'Disconnected');
        setStatus(dom.receiverStatus, 'error', info.error.message || 'Connection lost.');
      }
    },
    onApproved(message) {
      if (state.link !== getLink()) return;
      state.phase = 'approved';
      dom.joinPanel.hidden = true;
      dom.receiverRoom.hidden = false;
      dom.receiverRoomCode.textContent = state.code || '------';
      const approvedName = normalizeReceiverName(message.name || dom.receiverName.value);
      dom.receiverRoomName.textContent = approvedName;
      dom.receiverRoomNameInput.value = approvedName;
      dom.receiverName.value = approvedName;
      closeNameEditor();
      setBadge(dom.receiverRoomStatus, 'Approved', 'ok');
      setSignal(dom.receiverSignal, 'ok', 'Connected');
      updateReceiverLock(Boolean(message.locked));
      dom.receiverWaiting.hidden = Boolean(state.currentTransfer);
      if (state.currentTransfer) {
        setBadge(dom.rtBadge, 'Resuming', 'accent');
        dom.rtStatus.textContent = 'Resuming';
        dom.rtHint.hidden = false;
        dom.rtHint.dataset.tone = 'warn';
        dom.rtHint.textContent = 'Reconnected. Resuming from the last saved byte…';
      } else {
        dom.receiverWaiting.hidden = false;
      }
      if (message.resume?.jobId) {
        setBadge(dom.receiverRoomStatus, 'Resuming', 'accent');
      }
      if (message.locked) {
        showAlert('This room is locked. The sender must unlock it before new receivers can join.', {
          tone: 'warning',
          autoHideMs: 5000,
          key: 'room-lock',
        });
      }
      hideAlert('signaling');
    },
    onNameChanged(name) {
      if (state.link !== getLink()) return;
      const next = normalizeReceiverName(name);
      dom.receiverRoomName.textContent = next;
      dom.receiverRoomNameInput.value = next;
      dom.receiverName.value = next;
    },
    onRoomLockChanged(locked, message) {
      if (state.link !== getLink()) return;
      updateReceiverLock(locked);
      const text = message || (locked
        ? 'The sender locked the room. New receivers cannot join until it is unlocked.'
        : 'The sender unlocked the room. New receivers can join again.');
      showAlert(text, {
        tone: locked ? 'warning' : 'ok',
        autoHideMs: 5000,
        key: 'room-lock',
      });
      announce(locked ? 'Room locked by the sender.' : 'Room unlocked by the sender.');
    },
    onData(data) {
      if (state.link !== getLink()) return;
      handleReceiverData(data);
    },
    onDisconnected(reason) {
      if (state.link !== getLink()) return;
      setSignal(dom.receiverSignal, 'warn', 'Reconnecting…');
      setBadge(dom.receiverRoomStatus, 'Reconnecting', 'warn');
      if (state.currentTransfer) {
        state.interruptPromise = state.currentTransfer
          .interrupt()
          .then((info) => {
            state.resumeInfo = info;
            return info;
          })
          .catch(() => null);
        dom.rtHint.hidden = false;
        dom.rtHint.dataset.tone = 'warn';
        dom.rtHint.textContent = 'Connection lost. Keeping the partial file so the transfer can resume.';
        setBadge(dom.rtBadge, 'Paused', 'warn');
      } else {
        setStatus(dom.receiverStatus, 'warn', reason || 'Connection lost. Reconnecting…');
      }
    },
    onFatal(error) {
      if (state.link !== getLink()) return;
      if (state.currentTransfer) {
        void state.currentTransfer.discard();
        state.currentTransfer = null;
      }
      state.currentOffer = null;
      state.resumeInfo = null;
      state.interruptPromise = null;
      state.phase = 'idle';
      state.link = null;
      closeNameEditor();
      dom.receiverRoomLock.hidden = true;
      dom.joinPanel.hidden = false;
      dom.receiverRoom.hidden = true;
      dom.offerPanel.hidden = true;
      dom.receiverTransfer.hidden = true;
      dom.codeInput.disabled = false;
      dom.receiverName.disabled = false;
      updateConnectButton();
      const warning = error.code === 'room-locked' || error.code === 'room-full';
      setSignal(dom.receiverSignal, 'error', 'Disconnected');
      setStatus(dom.receiverStatus, warning ? 'warn' : 'error', error.message || 'The sender closed the room.');
      showAlert(error.message || 'The sender closed the room.', {
        tone: warning ? 'warning' : 'error',
        actionLabel: 'Back',
        onAction: () => resetReceiverFlow(),
      });
      announce(error.message || 'The sender closed the room.');
    },
    onError(error) {
      if (state.link !== getLink()) return;
      showAlert(error.message || 'The connection reported an error.', { tone: 'error' });
    },
    onReconnectFailed(error) {
      if (state.link !== getLink()) return;
      setSignal(dom.receiverSignal, 'error', 'Disconnected');
      setBadge(dom.receiverRoomStatus, 'Offline', 'danger');
      showAlert(error.message || 'Could not reconnect to the sender.', {
        tone: 'error',
        actionLabel: 'Retry',
        onAction: () => state.link?.reconnectNow(),
      });
    },
    prepareResume() {
      return state.interruptPromise || Promise.resolve();
    },
    getResumeState() {
      if (state.resumeInfo) return state.resumeInfo;
      if (state.currentTransfer) return state.currentTransfer.getResumeInfo();
      return null;
    },
  };
}

function handleReceiverData(data) {
  if (typeof data === 'string') {
    const message = parseControl(data);
    if (!message) return;
    if (message.type === 'offer') {
      void handleOffer(message);
      return;
    }
    if (message.type === 'meta' && state.currentTransfer) {
      if (Number(message.offset) > 0) {
        setBadge(dom.rtBadge, 'Resuming', 'accent');
        dom.rtStatus.textContent = 'Resuming';
      }
      void state.currentTransfer.handleData(data);
      return;
    }
    if (message.type === 'done' || message.type === 'cancel' || message.type === 'error') {
      if (state.currentTransfer) void state.currentTransfer.handleData(data);
      return;
    }
    return;
  }
  if (state.currentTransfer) {
    void state.currentTransfer.handleData(data);
  }
}

async function handleOffer(message) {
  if (!message || typeof message.jobId !== 'string') return;
  const size = Number(message.size);
  if (!Number.isSafeInteger(size) || size < 0) return;
  const capabilities = await detectReceiveCapabilities();
  state.receiveCapabilities = capabilities;
  const maxBytes = capabilities.maxBytes;
  const tooLarge = size > maxBytes;

  if (state.currentTransfer) {
    await state.currentTransfer.discard();
    state.currentTransfer = null;
  }
  state.currentOffer = {
    jobId: message.jobId,
    name: sanitizeFileName(message.name || 'package'),
    rawName: String(message.name || 'package'),
    size,
    mime: String(message.mime || 'application/octet-stream'),
    isZip: Boolean(message.isZip),
    fileCount: Number(message.fileCount) || 0,
  };
  state.resumeInfo = null;
  state.interruptPromise = null;
  state.receiveSpeed.reset();
  state.receiveProgress = null;

  dom.offerPanel.hidden = false;
  dom.receiverWaiting.hidden = true;
  dom.receiverTransfer.hidden = true;
  dom.rtDownload.hidden = true;
  dom.offerName.textContent = state.currentOffer.name;
  dom.offerSize.textContent = formatBytes(size);
  const meta = [state.currentOffer.isZip ? 'ZIP package' : 'Single file'];
  if (state.currentOffer.isZip && state.currentOffer.fileCount) meta.push(`${state.currentOffer.fileCount} files`);
  meta.push(
    capabilities.disk
      ? 'Save to disk available'
      : capabilities.opfs
        ? 'Browser storage available'
        : 'Browser memory only',
  );
  if (capabilities.opfs && capabilities.maxBytes < APP_CONFIG.maxFileSize) {
    meta.push(`${formatBytes(capabilities.maxBytes)} available`);
  }
  dom.offerMeta.textContent = meta.join(' · ');
  dom.offerHint.hidden = !tooLarge;
  if (tooLarge) {
    dom.offerHint.dataset.tone = 'error';
    const modeLabel = capabilities.disk
      ? 'saving to disk'
      : capabilities.opfs
        ? 'browser storage'
        : 'browser memory';
    dom.offerHint.textContent = `This package is ${formatBytes(size)}, but this browser can accept up to ${formatBytes(maxBytes)} using ${modeLabel}.`;
  }
  dom.btnAcceptDisk.hidden = !capabilities.disk;
  dom.btnAcceptOpfs.hidden = capabilities.disk || !capabilities.opfs;
  dom.btnAcceptMemory.hidden = capabilities.opfs && !capabilities.disk
    ? true
    : size > APP_CONFIG.memoryFallbackLimit;
  dom.btnAcceptDisk.disabled = size > APP_CONFIG.maxFileSize;
  dom.btnAcceptOpfs.disabled = size > capabilities.maxBytes;
  dom.btnAcceptMemory.disabled = size > APP_CONFIG.memoryFallbackLimit;
  dom.btnAcceptDisk.textContent = 'Choose save location';
  dom.btnAcceptOpfs.textContent = 'Save in browser';
  dom.btnAcceptMemory.textContent = 'Download to browser';
}

async function acceptOffer(mode) {
  const offer = state.currentOffer;
  if (!offer) return;
  const capabilities = state.receiveCapabilities || await detectReceiveCapabilities();
  const max = mode === 'disk'
    ? APP_CONFIG.maxFileSize
    : mode === 'opfs'
      ? capabilities.maxBytes
      : APP_CONFIG.memoryFallbackLimit;
  if (offer.size > max) {
    showAlert('This package is too large for the selected save mode.', { tone: 'error' });
    return;
  }

  let writer;
  let opfsName = null;
  try {
    if (mode === 'disk') {
      const handle = await window.showSaveFilePicker({
        suggestedName: sanitizeFileName(offer.name),
      });
      writer = new DiskWriter(handle, offer.name, offer.mime);
    } else if (mode === 'opfs') {
      const root = await navigator.storage.getDirectory();
      opfsName = `${APP_CONFIG.opfsPrefix}${Date.now()}-recv-${randomToken().slice(0, 8)}.part`;
      const handle = await root.getFileHandle(opfsName, { create: true });
      writer = new OpfsWriter(handle, offer.name, offer.mime, opfsName);
    } else {
      writer = new MemoryWriter(offer.name, offer.mime);
    }
  } catch (error) {
    if (opfsName) void removeOpfsFile(opfsName);
    if (error?.name === 'AbortError') return;
    showAlert(error?.message || 'Could not open the save destination.', { tone: 'error' });
    return;
  }

  if (!state.currentOffer || state.currentOffer.jobId !== offer.jobId) return;
  startIncomingTransfer(offer, writer, mode);
}

function startIncomingTransfer(offer, writer, mode) {
  if (state.currentTransfer) {
    void state.currentTransfer.discard();
  }
  state.currentOffer = null;
  state.resumeInfo = null;
  state.interruptPromise = null;
  state.receiveSpeed.reset();
  state.receiveProgress = null;
  dom.offerPanel.hidden = true;
  dom.receiverTransfer.hidden = false;
  dom.receiverWaiting.hidden = true;
  dom.rtRole.textContent = 'Receiving';
  dom.rtName.textContent = offer.name;
  setBadge(dom.rtBadge, 'Receiving', 'accent');
  dom.rtProgress.value = 0;
  dom.rtPercent.textContent = '0%';
  dom.rtBytes.textContent = `0 B / ${formatBytes(offer.size)}`;
  dom.rtStatus.textContent = 'Receiving';
  dom.rtSpeed.textContent = '—';
  dom.rtEta.textContent = '—';
  dom.rtRemaining.textContent = formatBytes(offer.size);
  dom.rtHint.hidden = true;
  dom.rtHint.textContent = '';
  dom.btnCancelReceive.hidden = false;
  dom.rtDownload.hidden = true;
  dom.rtDownload.removeAttribute('href');
  dom.rtDownload.removeAttribute('download');
  setBadge(dom.receiverRoomStatus, 'Transferring', 'accent');

  const transfer = new TransferReceiver({
    jobId: offer.jobId,
    name: offer.name,
    size: offer.size,
    mime: offer.mime,
    writer,
    sendControl: (message) => state.link?.sendControl(message),
    onProgress: ({ received, written, size }) => {
      if (state.currentTransfer !== transfer) return;
      updateReceiverProgress(received, written, size);
    },
    onDone: (result) => {
      if (state.currentTransfer !== transfer) return;
      handleReceiveDone(result, offer, mode);
    },
    onError: (error) => {
      if (state.currentTransfer !== transfer) return;
      state.currentTransfer = null;
      state.resumeInfo = null;
      state.interruptPromise = null;
      setBadge(dom.rtBadge, 'Failed', 'danger');
      dom.rtStatus.textContent = 'Failed';
      dom.rtHint.hidden = false;
      dom.rtHint.dataset.tone = 'error';
      dom.rtHint.textContent = error.message || 'The transfer failed.';
      dom.btnCancelReceive.hidden = true;
      setBadge(dom.receiverRoomStatus, 'Approved', 'ok');
      showAlert(error.message || 'The transfer failed.', { tone: 'error' });
      dom.receiverWaiting.hidden = false;
    },
    onCancel: (reason) => {
      if (state.currentTransfer !== transfer) return;
      state.currentTransfer = null;
      state.resumeInfo = null;
      state.interruptPromise = null;
      setBadge(dom.rtBadge, 'Canceled', 'warn');
      dom.rtStatus.textContent = 'Canceled';
      dom.rtHint.hidden = false;
      dom.rtHint.dataset.tone = 'warn';
      dom.rtHint.textContent = reason || 'The sender canceled the transfer.';
      dom.btnCancelReceive.hidden = true;
      setBadge(dom.receiverRoomStatus, 'Approved', 'ok');
      showAlert(reason || 'The sender canceled the transfer.', { tone: 'warning' });
      dom.receiverWaiting.hidden = false;
    },
    onInterrupted: (info) => {
      state.resumeInfo = info;
      setBadge(dom.rtBadge, 'Paused', 'warn');
      dom.rtStatus.textContent = 'Reconnecting';
      dom.rtHint.hidden = false;
      dom.rtHint.dataset.tone = 'warn';
      dom.rtHint.textContent = 'Connection lost. Reconnecting and resuming from the last saved byte…';
    },
  });
  state.currentTransfer = transfer;
  setBadge(dom.receiverRoomStatus, 'Transferring', 'accent');

  try {
    state.link?.sendControl({
      v: PROTOCOL_VERSION,
      type: 'accept',
      jobId: offer.jobId,
      offset: writer.written,
      mode,
    });
  } catch (error) {
    transfer.discard();
    state.currentTransfer = null;
    showAlert(error.message || 'Could not accept the package.', { tone: 'error' });
  }
}

function updateReceiverProgress(received, written, size) {
  state.receiveProgress = { received, written, size };
  state.receiveSpeed.add(received);
  if (state.transferFrame) return;
  state.transferFrame = requestAnimationFrame(() => {
    state.transferFrame = null;
    applyReceiverProgress();
  });
}

function applyReceiverProgress() {
  const transfer = state.currentTransfer;
  const progress = state.receiveProgress;
  if (!transfer || !progress) return;
  const { received, written, size } = progress;
  const percent = size > 0 ? clamp((received / size) * 100, 0, 100) : 100;
  const speed = state.receiveSpeed.getSpeed();
  const remaining = Math.max(0, size - received);
  dom.rtProgress.value = percent;
  dom.rtPercent.textContent = formatPercent(percent);
  dom.rtBytes.textContent = `${formatBytes(received)} / ${formatBytes(size)}`;
  dom.rtStatus.textContent = written < received ? 'Saving' : 'Receiving';
  dom.rtSpeed.textContent = formatSpeed(speed);
  dom.rtEta.textContent = speed > 0 ? formatEta(remaining / speed) : '—';
  dom.rtRemaining.textContent = formatBytes(remaining);
}

async function handleReceiveDone(result, offer, mode) {
  state.currentTransfer = null;
  state.currentOffer = null;
  state.resumeInfo = null;
  state.interruptPromise = null;
  state.receiveProgress = null;
  dom.rtProgress.value = 100;
  dom.rtPercent.textContent = '100%';
  dom.rtBytes.textContent = `${formatBytes(offer.size)} / ${formatBytes(offer.size)}`;
  dom.rtStatus.textContent = 'Saved';
  dom.rtSpeed.textContent = '—';
  dom.rtEta.textContent = '0s';
  dom.rtRemaining.textContent = '0 B';
  dom.btnCancelReceive.hidden = true;
  dom.rtHint.hidden = false;
  dom.rtHint.dataset.tone = 'ok';
  setBadge(dom.rtBadge, 'Done', 'ok');
  setBadge(dom.receiverRoomStatus, 'Approved', 'ok');

  const item = {
    id: offer.jobId,
    name: offer.name,
    size: offer.size,
    mode,
    url: null,
    fileHandle: result.fileHandle || null,
    opfsName: result.opfsName || null,
  };

  let downloadUrl = null;
  if (mode === 'memory' && result.blob) {
    downloadUrl = URL.createObjectURL(result.blob);
  } else if (mode === 'opfs' && result.fileHandle) {
    try {
      const file = await result.fileHandle.getFile();
      downloadUrl = URL.createObjectURL(file);
    } catch {
      downloadUrl = null;
    }
  }

  if (downloadUrl) {
    state.downloadUrl = downloadUrl;
    dom.rtDownload.href = downloadUrl;
    dom.rtDownload.download = sanitizeFileName(offer.name);
    dom.rtDownload.textContent = 'Download file';
    dom.rtDownload.hidden = false;
    item.url = downloadUrl;
    dom.rtHint.textContent = mode === 'opfs'
      ? 'Saved in browser storage. Use the download button to keep a copy.'
      : 'File is ready. Use the download button if it did not start.';
    try {
      dom.rtDownload.click();
    } catch {
      // The visible link is the fallback.
    }
  } else if (mode === 'opfs') {
    dom.rtDownload.hidden = true;
    dom.rtHint.dataset.tone = 'warn';
    dom.rtHint.textContent = 'The file was saved in browser storage but could not be opened for download. Try again or use a browser with file saving support.';
  } else {
    dom.rtDownload.hidden = true;
    dom.rtHint.textContent = 'Saved to your chosen location.';
  }

  state.receivedItems.unshift(item);
  trimReceivedMemory();
  renderReceivedItems();
  dom.receiverWaiting.hidden = false;
}

function trimReceivedMemory() {
  let total = state.receivedItems
    .filter((item) => item.mode === 'memory' && item.url)
    .reduce((sum, item) => sum + item.size, 0);
  if (total <= APP_CONFIG.memoryFallbackLimit) return;
  for (let index = state.receivedItems.length - 1; index >= 0 && total > APP_CONFIG.memoryFallbackLimit; index -= 1) {
    const item = state.receivedItems[index];
    if (item.mode !== 'memory' || !item.url) continue;
    URL.revokeObjectURL(item.url);
    item.url = null;
    item.expired = true;
    total -= item.size;
  }
}

function renderReceivedItems() {
  dom.receivedList.replaceChildren();
  dom.receivedEmpty.hidden = state.receivedItems.length > 0;
  dom.receivedSummary.textContent = state.receivedItems.length
    ? `${state.receivedItems.length} received`
    : 'None yet';
  for (const item of state.receivedItems) {
    const row = makeEl('div', 'received-row');
    const iconLabel = item.mode === 'disk' ? 'SAVED' : item.mode === 'opfs' ? 'STORED' : 'FILE';
    const icon = makeEl('span', 'package-icon', iconLabel);
    const main = makeEl('div', 'package-main');
    const modeLabel = item.mode === 'disk'
      ? 'Saved to disk'
      : item.mode === 'opfs'
        ? 'In browser storage'
        : 'In browser memory';
    main.append(
      makeEl('span', 'package-name', item.name),
      makeEl('span', 'package-meta', `${formatBytes(item.size)} · ${modeLabel}`),
    );
    row.append(icon, main);
    if (item.url) {
      const link = makeEl('a', '', 'Download');
      link.href = item.url;
      link.download = sanitizeFileName(item.name);
      row.append(link);
    } else if (item.expired) {
      row.append(makeEl('span', 'package-meta', 'Download expired'));
    }
    dom.receivedList.append(row);
  }
}

async function cancelReceive() {
  const transfer = state.currentTransfer;
  if (!transfer) return;
  if (!window.confirm('Cancel this transfer?')) return;
  try {
    await transfer.cancel('Receiver canceled the transfer.');
  } catch {
    await transfer.discard();
  }
  if (state.currentTransfer === transfer) {
    state.currentTransfer = null;
    state.resumeInfo = null;
    state.interruptPromise = null;
    setBadge(dom.rtBadge, 'Canceled', 'warn');
    dom.rtStatus.textContent = 'Canceled';
    dom.btnCancelReceive.hidden = true;
    dom.rtHint.hidden = false;
    dom.rtHint.dataset.tone = 'warn';
    dom.rtHint.textContent = 'Transfer canceled.';
    dom.receiverWaiting.hidden = false;
  }
}

function declineOffer() {
  const offer = state.currentOffer;
  if (!offer) return;
  try {
    state.link?.sendControl({
      v: PROTOCOL_VERSION,
      type: 'decline',
      jobId: offer.jobId,
      message: 'The receiver declined the package.',
    });
  } catch {
    // ignore
  }
  state.currentOffer = null;
  dom.offerPanel.hidden = true;
  dom.receiverWaiting.hidden = false;
}

/* ------------------------------------------------------------------ */
/* Reset / navigation                                                 */
/* ------------------------------------------------------------------ */

function stopSenderJobs() {
  for (const job of state.jobs) {
    clearTimeout(job.offerTimer);
    clearTimeout(job.completeTimer);
    job.abortController?.abort();
  }
}

function resetSenderFlow({ toLanding = true } = {}) {
  stopSenderJobs();
  state.room?.destroy();
  state.room = null;
  for (const packageInfo of state.packages) {
    if (packageInfo.opfsName) void removeOpfsFile(packageInfo.opfsName);
  }
  state.packages = [];
  state.jobs = [];
  state.receivers = [];
  state.activeJobs = 0;
  state.selectedPackageIds.clear();
  state.selectedReceiverTokens.clear();
  state.receiverSelectionTouched.clear();
  state.buildGeneration += 1;
  state.code = null;
  state.key = null;
  state.role = null;
  state.phase = 'idle';
  if (toLanding) {
    showView('landing');
    hideAlert();
    setSignal(dom.senderSignal, 'busy', 'Connecting…');
    dom.senderCode.textContent = '------';
  }
}

function resetReceiverFlow({ toLanding = true } = {}) {
  if (state.link) {
    state.link.destroy();
    state.link = null;
  }
  if (state.currentTransfer) {
    void state.currentTransfer.discard();
    state.currentTransfer = null;
  }
  clearReceiverState();
  state.currentOffer = null;
  state.role = null;
  state.phase = 'idle';
  state.code = null;
  state.key = null;
  dom.offerPanel.hidden = true;
  dom.receiverTransfer.hidden = true;
  dom.rtDownload.hidden = true;
  dom.receiverRoom.hidden = true;
  dom.receiverRoomLock.hidden = true;
  closeNameEditor();
  state.receiveCapabilities = null;
  dom.joinPanel.hidden = false;
  dom.codeInput.disabled = false;
  dom.receiverName.disabled = false;
  dom.codeInput.value = '';
  dom.codeInput.setAttribute('aria-invalid', 'false');
  setStatus(dom.receiverStatus, 'idle', 'Enter the code from the sender, or scan their QR.');
  setSignal(dom.receiverSignal, 'idle', 'Not connected');
  setBadge(dom.receiverAuthBadge, 'Private key', 'accent');
  renderReceivedItems();
  updateConnectButton();
  if (toLanding) {
    showView('landing');
    hideAlert();
  }
}

function requestSenderLeave() {
  const active = state.jobs.some((job) => ['offering', 'transferring', 'confirming'].includes(job.status));
  if (active && !window.confirm('Cancel active transfers and leave the room?')) return;
  resetSenderFlow();
}

function requestReceiverLeave() {
  const active = Boolean(state.currentTransfer);
  if (active && !window.confirm('Cancel the current transfer and leave the room?')) return;
  resetReceiverFlow();
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                       */
/* ------------------------------------------------------------------ */

let dragDepth = 0;

function wireEvents() {
  dom.btnSend.addEventListener('click', () => {
    void startSenderFlow();
  });
  dom.btnReceive.addEventListener('click', () => {
    startReceiverFlow();
  });

  dom.btnSenderBack.addEventListener('click', requestSenderLeave);
  dom.btnReceiverBack.addEventListener('click', requestReceiverLeave);
  dom.btnReceiverLeave.addEventListener('click', requestReceiverLeave);

  dom.btnCopyCode.addEventListener('click', () => {
    if (state.code) void copyAndPulse(dom.btnCopyCode, state.code);
  });
  dom.btnCopyLink.addEventListener('click', () => {
    if (state.code && state.key) void copyAndPulse(dom.btnCopyLink, buildJoinUrl(state.code, state.key));
  });
  dom.btnShowQr.addEventListener('click', showQr);
  dom.btnLock.addEventListener('click', updateLock);
  dom.btnSendSelected.addEventListener('click', sendSelected);

  dom.btnPickFiles.addEventListener('click', (event) => {
    event.stopPropagation();
    dom.fileInput.click();
  });
  dom.btnPickFolder.addEventListener('click', (event) => {
    event.stopPropagation();
    dom.folderInput.click();
  });
  dom.dropzone.addEventListener('click', () => dom.fileInput.click());
  dom.fileInput.addEventListener('change', () => {
    void addFromFileList(dom.fileInput.files, { folder: false });
    dom.fileInput.value = '';
  });
  dom.folderInput.addEventListener('change', () => {
    void addFromFileList(dom.folderInput.files, { folder: true });
    dom.folderInput.value = '';
  });

  dom.dropzone.addEventListener('dragenter', (event) => {
    event.preventDefault();
    dragDepth += 1;
    dom.dropzone.classList.add('is-dragover');
  });
  dom.dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  dom.dropzone.addEventListener('dragleave', (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dom.dropzone.classList.remove('is-dragover');
  });
  dom.dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    dom.dropzone.classList.remove('is-dragover');
    if (event.dataTransfer) void addFromDrop(event.dataTransfer);
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  dom.pendingList.addEventListener('click', (event) => {
    const approve = event.target.closest('[data-approve]');
    if (approve) {
      state.room?.approve(approve.dataset.approve);
      return;
    }
    const decline = event.target.closest('[data-decline]');
    if (decline) state.room?.decline(decline.dataset.decline);
  });

  dom.receiverList.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-receiver-select]');
    if (!checkbox) return;
    const token = checkbox.dataset.receiverSelect;
    state.receiverSelectionTouched.add(token);
    if (checkbox.checked) state.selectedReceiverTokens.add(token);
    else state.selectedReceiverTokens.delete(token);
    updateSendButton();
  });

  dom.receiverList.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-receiver]');
    if (!remove) return;
    const token = remove.dataset.removeReceiver;
    if (window.confirm('Remove this receiver from the room?')) {
      state.room?.revoke(token);
    }
  });

  dom.packageList.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-package-select]');
    if (!checkbox) return;
    if (checkbox.checked) state.selectedPackageIds.add(checkbox.dataset.packageSelect);
    else state.selectedPackageIds.delete(checkbox.dataset.packageSelect);
    updateSendButton();
  });

  dom.packageList.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-package]');
    if (!remove) return;
    const packageInfo = findPackage(remove.dataset.removePackage);
    if (packageInfo) void removePackage(packageInfo);
  });

  dom.jobList.addEventListener('click', (event) => {
    const cancel = event.target.closest('[data-cancel-job]');
    if (cancel) {
      const job = findJob(cancel.dataset.cancelJob);
      if (job) cancelJob(job);
      return;
    }
    const retry = event.target.closest('[data-retry-job]');
    if (retry) {
      const job = findJob(retry.dataset.retryJob);
      if (job) retryJob(job);
    }
  });

  dom.codeInput.addEventListener('input', updateConnectButton);
  dom.codeInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!dom.btnConnect.disabled) void connectReceiver();
  });
  dom.btnConnect.addEventListener('click', () => void connectReceiver());

  dom.btnAcceptDisk.addEventListener('click', () => void acceptOffer('disk'));
  dom.btnAcceptOpfs.addEventListener('click', () => void acceptOffer('opfs'));
  dom.btnAcceptMemory.addEventListener('click', () => void acceptOffer('memory'));
  dom.btnDeclineOffer.addEventListener('click', declineOffer);
  dom.btnCancelReceive.addEventListener('click', () => void cancelReceive());

  dom.btnEditName.addEventListener('click', openNameEditor);
  dom.nameEditor.addEventListener('submit', saveReceiverName);
  dom.btnCancelName.addEventListener('click', () => closeNameEditor({ returnFocus: true }));
  dom.receiverRoomNameInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeNameEditor({ returnFocus: true });
  });

  dom.btnCloseQr.addEventListener('click', closeQr);
  dom.btnCopyQrLink.addEventListener('click', () => {
    if (dom.qrLink.value) void copyAndPulse(dom.btnCopyQrLink, dom.qrLink.value);
  });
  dom.btnShareLink.addEventListener('click', () => void shareQrLink());
  dom.qrDialog.addEventListener('click', (event) => {
    if (event.target === dom.qrDialog) closeQr();
  });
  dom.qrDialog.addEventListener('close', () => {
    state.qrOpen = false;
    setCursorSuppressed(false);
  });

  dom.alertDismiss.addEventListener('click', () => hideAlert());
  dom.alertAction.addEventListener('click', () => {
    const action = state.alertAction;
    hideAlert();
    if (typeof action === 'function') action();
  });

  window.addEventListener('beforeunload', (event) => {
    const activeJobs = state.jobs.some((job) =>
      ['offering', 'transferring', 'confirming'].includes(job.status),
    );
    if (!activeJobs && !state.currentTransfer) return;
    event.preventDefault();
    event.returnValue = '';
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    const active = state.jobs.some((job) => job.status === 'transferring');
    if (active || state.currentTransfer) {
      showAlert('Keep this tab visible. Browsers throttle background tabs and can slow the transfer.', {
        tone: 'warning',
        autoHideMs: 6000,
      });
    }
  });
}

async function addFromFileList(fileList, { folder }) {
  if (!fileList || !fileList.length) return;
  try {
    const selection = collectFromFileList(fileList, { folder });
    addPackageFromSelection(selection);
  } catch (error) {
    showAlert(error?.message || 'Could not read that selection.', { tone: 'error' });
  }
}

async function addFromDrop(dataTransfer) {
  try {
    const selection = await collectFromDrop(dataTransfer);
    addPackageFromSelection(selection);
  } catch (error) {
    showAlert(error?.message || 'Could not read the dropped items.', { tone: 'error' });
  }
}

/* ------------------------------------------------------------------ */
/* Init                                                               */
/* ------------------------------------------------------------------ */

function init() {
  initEffects();
  wireEvents();
  showView('landing');

  if (location.protocol === 'file:') {
    showAlert('Open this page over HTTP or HTTPS. Browsers block WebRTC and folder ZIPs on file:// pages.', {
      tone: 'error',
    });
  } else if (!globalThis.RTCPeerConnection || !globalThis.Peer) {
    showAlert('This browser does not support WebRTC data channels or PeerJS failed to load.', {
      tone: 'error',
    });
  } else if (!canUseOpfs()) {
    showAlert('This browser cannot build folder ZIPs because browser storage is unavailable. Single files still work.', {
      tone: 'warning',
      autoHideMs: 7000,
    });
  }

  const invite = parseJoinHash();
  if (invite.code) {
    startReceiverFlow({
      code: invite.code,
      key: invite.key,
      autoConnect: true,
    });
  }
}

init();
