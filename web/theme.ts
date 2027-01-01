// Light, dark, or follow the system. The choice is kept in this browser only.
const KEY = 'theme';

export function setUpTheme(group: HTMLElement): void {
  const apply = (value: string) => {
    if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value;
    else delete document.documentElement.dataset.theme;
  };
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage blocked: the choice lasts until reload */ }
  const value = saved === 'light' || saved === 'dark' ? saved : 'auto';
  group.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.checked = true;
  apply(value);
  group.addEventListener('change', (e) => {
    const chosen = (e.target as HTMLInputElement).value;
    apply(chosen);
    try { localStorage.setItem(KEY, chosen); } catch { /* as above */ }
  });
}
