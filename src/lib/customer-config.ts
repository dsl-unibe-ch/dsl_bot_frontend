import { PUBLIC_API } from '$env/static/public';
import { version } from '$app/environment';
import customerConfigData from './customer-config.json';
import { MsalAuth, type MsalCustomerConfig } from './msal-auth';

export interface CustomerConfigEntry {
	auth: boolean;
	msal?: MsalCustomerConfig;
	introduction_text?: string;
}

type CustomerConfigMap = Record<string, CustomerConfigEntry>;

const configMap = customerConfigData as CustomerConfigMap;

/** Details shown (and copyable) on the "customer not resolved" screen. */
export interface CustomerInitErrorDetails {
	customerId: string;
	status: number | null;
	detail: string;
	timestamp: string;
	frontendVersion: string;
}

/** Raised when the customer for this page cannot be resolved. There is no fallback customer. */
export class CustomerInitError extends Error {
	readonly details: CustomerInitErrorDetails;

	constructor(customerId: string, status: number | null, detail: string) {
		super(detail);
		this.name = 'CustomerInitError';
		this.details = {
			customerId: customerId || '<missing>',
			status,
			detail,
			timestamp: new Date().toISOString(),
			frontendVersion: version
		};
	}

	/** Plain-text report for support requests. */
	toReport(): string {
		const d = this.details;
		return [
			`customer_id: ${d.customerId}`,
			`status: ${d.status ?? 'no response'}`,
			`detail: ${d.detail}`,
			`time: ${d.timestamp}`,
			`frontend version: ${d.frontendVersion}`,
			`page: ${typeof window === 'undefined' ? '' : window.location.href}`
		].join('\n');
	}
}

async function readDetail(res: Response): Promise<string> {
	const text = await res.text();
	try {
		const detail = JSON.parse(text)?.detail;
		if (typeof detail === 'string') return detail;
		if (detail !== undefined) return JSON.stringify(detail);
	} catch {
		// Not JSON: fall through to the raw body.
	}
	return text || res.statusText;
}

/** Resolves per-customer settings (e.g. whether login is required) and initializes the frontend for the current customer. */
export class CustomerConfig {
	readonly customerName: string;
	readonly auth: boolean;
	readonly msal?: MsalCustomerConfig;
	readonly introductionText: string;

	private constructor(customerName: string, entry: CustomerConfigEntry) {
		this.customerName = customerName;
		this.auth = entry.auth;
		this.msal = entry.msal;
		this.introductionText = entry.introduction_text ?? '';
	}

	/**
	 * Starts a backend session for the exact registry customer ID, then applies the local customer_config.
	 * Throws CustomerInitError if the ID is missing, unknown, inactive, or the backend is unreachable.
	 */
	static async init(customerId: string): Promise<CustomerConfig> {
		if (!customerId) {
			throw new CustomerInitError('', null, 'No customer_id in the page URL.');
		}
		let res: Response;
		try {
			res = await fetch(
				`${PUBLIC_API}/initialize-agent?customer_id=${encodeURIComponent(customerId)}`,
				{ credentials: 'include' }
			);
		} catch (error) {
			throw new CustomerInitError(customerId, null, `Backend unreachable: ${String(error)}`);
		}
		if (!res.ok) {
			throw new CustomerInitError(customerId, res.status, await readDetail(res));
		}
		const data = await res.json();
		const customerName = data?.customer_name || '';
		if (customerName !== customerId) {
			throw new CustomerInitError(
				customerId,
				res.status,
				`Backend resolved a different customer: "${customerName}".`
			);
		}
		const entry = configMap[customerName];
		if (!entry) {
			throw new CustomerInitError(
				customerId,
				res.status,
				`No entry for "${customerName}" in the frontend customer-config.json.`
			);
		}
		return new CustomerConfig(customerName, entry);
	}

	/** Builds the MsalAuth instance for this customer. Throws if auth is required but no msal config is set. */
	createMsalAuth(): MsalAuth {
		if (!this.msal) {
			throw new Error(`No msal config found for customer "${this.customerName}"`);
		}
		return new MsalAuth(this.msal);
	}
}
