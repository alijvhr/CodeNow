/* Contract: the open project: its record, connection, backend target and root path. */
export const app = { project: null, connection: null, target: null, root: '' };
let focusedDocument;
/** The document of the window the user is in: dialogs, menus and toasts open there. */
export const activeDocument = () => focusedDocument?.defaultView && !focusedDocument.defaultView.closed ? focusedDocument : document;
export const setActiveDocument = (doc) => { focusedDocument = doc; };
export const isMobile = () => matchMedia('(max-width: 768px)').matches;
// Android has no second window (its wide screens included).
export const canDetach = () => !isMobile() && !/Android/i.test(navigator.userAgent);
export const relative = (path) => path.startsWith(`${app.root}/`) ? path.slice(app.root.length + 1) : path;
