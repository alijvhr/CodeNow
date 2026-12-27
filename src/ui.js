/* Contract: shared DOM helpers: element builder, dialogs (text, confirm, choice), toasts, context menus and the app event bus. */
import { icon } from './icons.js';
import { activeDocument } from './state.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** el('button.btn', { onclick }, 'Text', child) — attributes starting with `on` become listeners. */
export const el = (spec, attrs = {}, ...children) => {
    const [tag, ...classes] = spec.split('.');
    const node = document.createElement(tag || 'div');
    if (classes.length) node.className = classes.join(' ');
    for (const [name, value] of Object.entries(attrs ?? {})) {
        if (value === undefined || value === null || value === false) continue;
        if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
        else if (name === 'dataset') Object.assign(node.dataset, value);
        else if (name === 'icon') node.append(icon(value));
        else if (name in node && name !== 'list' && typeof value !== 'string') node[name] = value;
        else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
};

export const iconButton = (name, label, onclick, extra = {}) => el('button.ib', { type: 'button', title: label, 'aria-label': label, onclick, ...extra }, icon(name));

export const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, handler) => bus.addEventListener(name, (event) => handler(event.detail));

export const toast = (message, kind = 'info', ms = 4000) => {
    const doc = activeDocument();
    const host = $('[data-toasts]', doc) ?? doc.body.appendChild(el('div.toasts', { 'data-toasts': '', role: 'status', 'aria-live': 'polite' }));
    const item = el(`div.toast.${kind}`, {}, String(message));
    host.append(item);
    setTimeout(() => item.remove(), kind === 'error' ? Math.max(ms, 8000) : ms);
    item.onclick = () => item.remove();
};

/** Opens a modal dialog with `content`; resolves with what `close(value)` passes. */
export const modal = (title, build, { wide = false } = {}) => new Promise((resolve) => {
    const dialog = el(`dialog.modal${wide ? '.wide' : ''}`, { 'aria-label': title });
    const close = (value) => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.append(el('header.modal-head', {}, el('strong', {}, title), iconButton('x', 'Close', () => close(undefined))), build(close));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(undefined); });
    activeDocument().body.append(dialog);
    dialog.showModal();
    dialog.querySelector('[autofocus], input, textarea, select, button.pri')?.focus();
});

export const askText = (title, { value = '', label = title, placeholder = '', multiline = false } = {}) => modal(title, (close) => {
    const input = el(multiline ? 'textarea.in' : 'input.in', { value, placeholder, 'aria-label': label, autofocus: true, spellcheck: 'false' });
    if (multiline) input.value = value;
    const form = el('form.modal-body', { onsubmit: (event) => { event.preventDefault(); close(input.value); } },
        el('label.field', {}, el('span', {}, label), input),
        el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit' }, 'OK')));
    queueMicrotask(() => { input.focus(); if (!multiline) input.select(); });
    return form;
});

/** Resolves with the chosen option's value; `options` = [{ label, value, primary?, danger? }]. */
export const askChoice = (title, message, options) => modal(title, (close) => el('div.modal-body', {},
    el('p.message', {}, message),
    el('div.actions', {}, options.map((option) => el(`button.btn${option.primary ? '.pri' : ''}${option.danger ? '.danger' : ''}`,
        { type: 'button', onclick: () => close(option.value) }, option.label)))));

export const confirmAction = async (title, message, label = 'OK', danger = false) =>
    (await askChoice(title, message, [{ label: 'Cancel', value: false }, { label, value: true, primary: !danger, danger }])) === true;

let openMenu = null;
const dismissMenu = (event) => { if (openMenu && !openMenu.contains(event.target)) openMenu.remove(); };
/** A context menu at the pointer or under `anchor`; items = [{ label, run, shortcut?, disabled? } | '-']. */
export const showMenu = (event, items, anchor) => {
    openMenu?.remove();
    event?.preventDefault?.();
    const menu = el('div.menu', { role: 'menu' }, items.filter(Boolean).map((item) => item === '-' ? el('hr') :
        el('button.menu-item', { type: 'button', role: 'menuitem', disabled: item.disabled, onclick: () => { menu.remove(); item.run(); } },
            el('span', {}, item.label), item.shortcut ? el('kbd', {}, item.shortcut) : null)));
    const doc = anchor?.ownerDocument ?? event?.target?.ownerDocument ?? activeDocument();
    const { innerWidth, innerHeight } = doc.defaultView;
    doc.addEventListener('pointerdown', dismissMenu);
    doc.body.append(menu);
    const rect = anchor?.getBoundingClientRect();
    const x = rect ? rect.left : event?.clientX ?? 0;
    const y = rect ? rect.bottom : event?.clientY ?? 0;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
    menu.style.top = `${Math.max(4, y + height > innerHeight ? y - height : y)}px`;
    openMenu = menu;
    menu.querySelector('button:not([disabled])')?.focus();
    menu.addEventListener('keydown', (key) => {
        const buttons = $$('button:not([disabled])', menu);
        const index = buttons.indexOf(menu.ownerDocument.activeElement);
        if (key.key === 'Escape') menu.remove();
        if (key.key === 'ArrowDown') buttons[(index + 1) % buttons.length]?.focus();
        if (key.key === 'ArrowUp') buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    });
};

/** Runs `task` with a busy indicator; reports a thrown error as a toast and returns undefined. */
export const busy = async (label, task) => {
    const status = $('[data-status-task]');
    if (status) status.textContent = `${label}…`;
    try {
        return await task();
    } catch (error) {
        toast(`${label}: ${error?.message ?? error}`, 'error');
        return undefined;
    } finally {
        if (status && status.textContent === `${label}…`) status.textContent = '';
    }
};
