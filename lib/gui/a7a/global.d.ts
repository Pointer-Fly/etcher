import type { A7aApi } from './api';

declare global {
	interface Window {
		a7a: A7aApi;
	}
}

export {};
