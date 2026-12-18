const list = document.getElementById('list');
async function api(path, opts) { const r = await fetch(`/api/todos${path}`, { headers: { 'content-type': 'application/json' }, ...opts }); return r.status === 204 ? null : r.json(); }
async function render() {
  const todos = await api('');
  list.replaceChildren(...todos.map(t => {
    const li = document.createElement('li'); li.className = t.done ? 'done' : '';
    const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: t.done }); cb.onchange = async () => { await api(`/${t.id}`, { method: 'PATCH', body: JSON.stringify({ done: cb.checked }) }); render(); };
    const span = document.createElement('span'); span.textContent = t.title; // textContent: never innerHTML with user data
    const del = Object.assign(document.createElement('button'), { textContent: '✕', ariaLabel: `Delete ${t.title}` }); del.onclick = async () => { await api(`/${t.id}`, { method: 'DELETE' }); render(); };
    li.append(cb, span, del); return li;
  }));
}
document.getElementById('add').onsubmit = async e => { e.preventDefault(); const input = document.getElementById('title'); await api('', { method: 'POST', body: JSON.stringify({ title: input.value }) }); input.value = ''; render(); };
render();
