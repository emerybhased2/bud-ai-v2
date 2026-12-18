const btn = document.getElementById('count');
chrome.storage.local.get({ count: 0 }, ({ count }) => { btn.textContent = `Clicked ${count} times`; });
btn.addEventListener('click', () => chrome.storage.local.get({ count: 0 }, ({ count }) => { chrome.storage.local.set({ count: count + 1 }); btn.textContent = `Clicked ${count + 1} times`; }));
