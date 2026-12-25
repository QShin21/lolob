/** Settings show four common tasks first. Opens the full list when the wanted task is folded away. */
export async function openSettingsTab(page, name) {
  const tabs = page.getByRole('tablist', { name: '连接与输出任务' }), tab = tabs.getByRole('tab', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
  await tabs.waitFor();
  const more = page.locator('.settings-directory-more[aria-expanded="false"]');
  if (!await tab.count() && await more.count()) await more.click();
  await tab.click();
}
