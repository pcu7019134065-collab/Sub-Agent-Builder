const on = document.getElementById('on');
const snd = document.getElementById('snd');
const sp = document.getElementById('sp');
const spv = document.getElementById('spv');
const fmt = v => '×' + Number(v).toFixed(2).replace(/0$/, '');

chrome.storage.local.get(['enabled', 'sound', 'speed'], v => {
  on.checked = v.enabled !== false;
  snd.checked = v.sound !== false;
  sp.value = typeof v.speed === 'number' ? v.speed : 1;
  spv.textContent = fmt(sp.value);
});
on.addEventListener('change', () => chrome.storage.local.set({ enabled: on.checked }));
snd.addEventListener('change', () => chrome.storage.local.set({ sound: snd.checked }));
sp.addEventListener('input', () => {
  spv.textContent = fmt(sp.value);
  chrome.storage.local.set({ speed: parseFloat(sp.value) });
});
document.getElementById('replay').addEventListener('click', async () => {
  await chrome.storage.local.set({ enabled: true, skipUntil: 0 });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) chrome.tabs.reload(tab.id);
  window.close();
});
