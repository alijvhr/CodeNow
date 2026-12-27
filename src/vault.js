/* Contract: SSH connections (with their secrets) encrypted at rest in IndexedDB under a non-extractable AES-GCM key, as in ControlNow. */
let opened;
let key;

const storage = async (mode, callback) => {
    opened ??= new Promise((resolve, reject) => {
        const request = indexedDB.open('codenow', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('vault');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const database = await opened;
    return new Promise((resolve, reject) => {
        const transaction = database.transaction('vault', mode);
        const request = callback(transaction.objectStore('vault'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
    });
};

const vaultKey = () => key ??= (async () => {
    const existing = await storage('readonly', (store) => store.get('key'));
    if (existing) return existing;
    const created = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await storage('readwrite', (store) => store.put(created, 'key'));
    return created;
})();

export const loadConnections = async () => {
    const record = await storage('readonly', (store) => store.get('connections'));
    if (!record) return [];
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv }, await vaultKey(), record.data);
    return JSON.parse(new TextDecoder().decode(plain));
};

export const saveConnections = async (connections) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vaultKey(), new TextEncoder().encode(JSON.stringify(connections)));
    await storage('readwrite', (store) => store.put({ iv, data }, 'connections'));
};
