/**
 * IndexedDB-backed JSON cache for payloads that outgrow localStorage's
 * ~5 MB quota (full repository data and project view items). Values are
 * stored as JSON strings so Svelte's reactive proxies and plain objects can
 * both be written without a structured-clone failure.
 *
 * All operations share a mutation queue. A read that starts after a clear or
 * delete therefore observes the cleared state; a read that was already in
 * flight may still return the older snapshot (callers own that race).
 */

const DB_NAME = 'unblock-cache';
const DB_VERSION = 1;
const STORE_NAME = 'json';
const OPEN_TIMEOUT_MS = 750;

export interface IdbEntry<T> {
	storedAt: number;
	data: T;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
	const run = queue.then(operation, operation);
	queue = run.then(
		() => undefined,
		() => undefined
	);
	return run;
}

function openDb(): Promise<IDBDatabase | null> {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve) => {
		if (typeof indexedDB === 'undefined') {
			resolve(null);
			return;
		}
		let settled = false;
		let request: IDBOpenDBRequest;
		const finish = (db: IDBDatabase | null): void => {
			if (settled) {
				db?.close();
				return;
			}
			settled = true;
			resolve(db);
		};
		try {
			request = indexedDB.open(DB_NAME, DB_VERSION);
		} catch {
			resolve(null);
			return;
		}
		// A blocked upgrade should not hang the caller forever; fall back to
		// localStorage for this session.
		const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
		};
		request.onsuccess = () => {
			clearTimeout(timer);
			const db = request.result;
			// Let another tab upgrade the schema without blocking it forever.
			db.onversionchange = () => db.close();
			finish(db);
		};
		request.onerror = () => {
			clearTimeout(timer);
			finish(null);
		};
		request.onblocked = () => {
			clearTimeout(timer);
			finish(null);
		};
	});
	return dbPromise;
}

/** Wait for earlier mutations, then read one JSON entry. */
export function idbReadJson<T>(key: string): Promise<IdbEntry<T> | null> {
	return enqueue(async () => {
		const db = await openDb();
		if (!db) return null;
		return new Promise((resolve) => {
			let tx: IDBTransaction;
			try {
				tx = db.transaction(STORE_NAME, 'readonly');
			} catch {
				resolve(null);
				return;
			}
			const request = tx.objectStore(STORE_NAME).get(key);
			request.onsuccess = () => {
				const record = request.result as { storedAt?: unknown; json?: unknown } | undefined;
				if (
					!record ||
					typeof record.storedAt !== 'number' ||
					!Number.isFinite(record.storedAt) ||
					typeof record.json !== 'string'
				) {
					resolve(null);
					return;
				}
				try {
					resolve({
						storedAt: record.storedAt,
						data: JSON.parse(record.json) as T
					});
				} catch {
					resolve(null);
				}
			};
			request.onerror = () => resolve(null);
			tx.onabort = () => resolve(null);
		});
	});
}

/** Serialize at call time, then persist through the mutation queue. */
export function idbWriteJson<T>(key: string, data: T, storedAt: number): Promise<boolean> {
	let json: string;
	try {
		json = JSON.stringify(data);
	} catch {
		return Promise.resolve(false);
	}
	return enqueue(async () => {
		const db = await openDb();
		if (!db) return false;
		return new Promise((resolve) => {
			let tx: IDBTransaction;
			try {
				tx = db.transaction(STORE_NAME, 'readwrite');
			} catch {
				resolve(false);
				return;
			}
			tx.oncomplete = () => resolve(true);
			tx.onabort = () => resolve(false);
			tx.onerror = () => resolve(false);
			try {
				tx.objectStore(STORE_NAME).put({ storedAt, json }, key);
			} catch {
				resolve(false);
			}
		});
	});
}

export function idbDelete(key: string): Promise<void> {
	return enqueue(async () => {
		const db = await openDb();
		if (!db) return;
		return new Promise((resolve) => {
			let tx: IDBTransaction;
			try {
				tx = db.transaction(STORE_NAME, 'readwrite');
			} catch {
				resolve();
				return;
			}
			tx.oncomplete = () => resolve();
			tx.onabort = () => resolve();
			tx.onerror = () => resolve();
			try {
				tx.objectStore(STORE_NAME).delete(key);
			} catch {
				resolve();
			}
		});
	});
}

/** Delete every key matching a prefix/predicate without clearing unrelated projects. */
export function idbDeleteWhere(predicate: (key: string) => boolean): Promise<void> {
	return enqueue(async () => {
		const db = await openDb();
		if (!db) return;
		return new Promise((resolve) => {
			let tx: IDBTransaction;
			try {
				tx = db.transaction(STORE_NAME, 'readwrite');
			} catch {
				resolve();
				return;
			}
			tx.oncomplete = () => resolve();
			tx.onabort = () => resolve();
			tx.onerror = () => resolve();
			const store = tx.objectStore(STORE_NAME);
			const request = store.openKeyCursor();
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor) return;
				if (typeof cursor.key === 'string' && predicate(cursor.key)) {
					store.delete(cursor.key);
				}
				cursor.continue();
			};
			request.onerror = () => resolve();
		});
	});
}

/** Clear the store entirely (sign-out). */
export function idbClear(): Promise<void> {
	return enqueue(async () => {
		const db = await openDb();
		if (!db) return;
		return new Promise((resolve) => {
			let tx: IDBTransaction;
			try {
				tx = db.transaction(STORE_NAME, 'readwrite');
			} catch {
				resolve();
				return;
			}
			tx.oncomplete = () => resolve();
			tx.onabort = () => resolve();
			tx.onerror = () => resolve();
			try {
				tx.objectStore(STORE_NAME).clear();
			} catch {
				resolve();
			}
		});
	});
}
