import { expect, type Page } from '@playwright/test';

export async function currentTitle(p: Page, title: string) {
  const queue = p.locator('.room-dock').getByText('Queue');
  const open = await p.locator('.queue-panel').isVisible();
  if (!open) await queue.click();
  await expect(p.locator('.queue-item.current strong')).toHaveText(title);
  if (!open) await queue.click();
}
