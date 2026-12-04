import { expect, test, type Page } from '@playwright/test';

const API = 'https://api.test';
const NOT_RESOLVED = /der Kunde konnte nicht ermittelt werden/;

/** Records every /initialize-agent call and answers with the given handler. */
async function mockInitialize(
	page: Page,
	respond: Parameters<Page['route']>[1]
): Promise<(string | null)[]> {
	const requested: (string | null)[] = [];
	await page.route(`${API}/initialize-agent**`, async (route, request) => {
		requested.push(new URL(request.url()).searchParams.get('customer_id'));
		await respond(route, request);
	});
	return requested;
}

async function expectNotResolved(page: Page, ...reportParts: string[]) {
	await page.getByRole('button', { name: 'Akzeptieren' }).click();
	const error = page.getByTestId('customer-init-error');
	await expect(error).toBeVisible();
	await expect(error).toContainText(NOT_RESOLVED);
	await expect(error).toContainText('kb-support.dsl@unibe.ch');
	await expect(page.getByPlaceholder('Nachricht eingeben...')).toHaveCount(0);

	const report = page.getByTestId('customer-init-error-report');
	await expect(report).toBeHidden(); // collapsed by default
	await page.getByText('Fehlerdetails', { exact: true }).click();
	await expect(report).toBeVisible();
	for (const part of reportParts) {
		await expect(report).toContainText(part);
	}
}

test('default: resolves by customer_id and chats without origin', async ({ page }) => {
	const requested = await mockInitialize(page, (route) =>
		route.fulfill({ json: { session_id: crypto.randomUUID(), customer_name: 'default' } })
	);
	let invokeBody: Record<string, unknown> | null = null;
	await page.route(`${API}/invoke-agent`, async (route) => {
		invokeBody = route.request().postDataJSON();
		await route.fulfill({ json: { output: 'E2E-Antwort-42', sources: [] } });
	});

	await page.goto('/?customer_id=default');
	await page.getByRole('button', { name: 'Akzeptieren' }).click();
	const input = page.getByPlaceholder('Nachricht eingeben...');
	await expect(input).toBeVisible();
	expect(requested).toEqual(['default']);

	await input.fill('Hallo');
	await input.press('Enter');
	await expect(page.getByText('E2E-Antwort-42')).toBeVisible();
	expect(invokeBody).toEqual({ text: 'Hallo' });
});

test('missing customer_id shows the error without calling the backend', async ({ page }) => {
	const requested = await mockInitialize(page, (route) => route.abort());
	await page.goto('/');
	await expectNotResolved(page, 'customer_id: <missing>', 'status: no response');
	expect(requested).toEqual([]);
});

test('legacy ?url= links are no longer accepted', async ({ page }) => {
	const requested = await mockInitialize(page, (route) => route.abort());
	await page.goto(`/?url=${encodeURIComponent('https://www.bnf.unibe.ch/')}`);
	await expectNotResolved(page, 'customer_id: <missing>');
	expect(requested).toEqual([]);
});

test('unknown customer (404) shows backend detail', async ({ page }) => {
	await mockInitialize(page, (route) =>
		route.fulfill({ status: 404, json: { detail: "Unknown customer_id 'nope'." } })
	);
	await page.goto('/?customer_id=nope');
	await expectNotResolved(page, 'customer_id: nope', 'status: 404', "Unknown customer_id 'nope'.");
});

test('inactive customer (403) shows backend detail', async ({ page }) => {
	await mockInitialize(page, (route) =>
		route.fulfill({
			status: 403,
			json: { detail: "Customer 'paused' is not active (status: archived)." }
		})
	);
	await page.goto('/?customer_id=paused');
	await expectNotResolved(page, 'customer_id: paused', 'status: 403', 'is not active');
});

test('backend unreachable shows the error', async ({ page }) => {
	await mockInitialize(page, (route) => route.abort('connectionrefused'));
	await page.goto('/?customer_id=bnf');
	await expectNotResolved(page, 'customer_id: bnf', 'status: no response', 'Backend unreachable');
});

test('backend resolving a different customer is rejected', async ({ page }) => {
	await mockInitialize(page, (route) =>
		route.fulfill({ json: { session_id: crypto.randomUUID(), customer_name: 'default' } })
	);
	await page.goto('/?customer_id=bnf');
	await expectNotResolved(page, 'customer_id: bnf', 'different customer');
});

test('customer_id is URL-encoded when sent to the backend', async ({ page }) => {
	let rawQuery = '';
	await page.route(`${API}/initialize-agent**`, async (route, request) => {
		rawQuery = new URL(request.url()).search;
		await route.fulfill({ status: 404, json: { detail: 'Unknown' } });
	});
	await page.goto(`/?customer_id=${encodeURIComponent('a&b=c')}`);
	await expect(page.getByTestId('customer-init-error')).toBeVisible();
	expect(rawQuery).toBe('?customer_id=a%26b%3Dc');
});
