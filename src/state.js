/* Contract: the open project: its record, connection, backend target and root path. */
export const app = { project: null, connection: null, target: null, root: '' };
export const isMobile = () => matchMedia('(max-width: 768px)').matches;
export const relative = (path) => path.startsWith(`${app.root}/`) ? path.slice(app.root.length + 1) : path;
