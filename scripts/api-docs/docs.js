const sidebar = document.querySelector('#sidebar');
const menu = document.querySelector('#menu');
const filter = document.querySelector('#filter');
function openMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    sidebar.classList.toggle('open', open);
}
menu.addEventListener('click', () => openMenu(!sidebar.classList.contains('open')));
document.addEventListener('click', event => {
    if (!menu.contains(event.target) && (!sidebar.contains(event.target) || event.target.closest('a'))) openMenu(false);
});
document.addEventListener('keydown', event => {
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.matches('input,textarea')) {
        event.preventDefault();
        if (menu.offsetWidth) openMenu(true);
        filter.focus();
    }
    if (event.key === 'Escape') {
        filter.value = '';
        filter.dispatchEvent(new Event('input'));
        filter.blur();
        openMenu(false);
    }
});
filter.addEventListener('input', () => {
    const query = filter.value.trim().toLowerCase();
    for (const a of sidebar.querySelectorAll('a')) {
        a.hidden = !(a.textContent + ' ' + (a.dataset.query || '')).toLowerCase().includes(query);
    }
    for (const group of sidebar.querySelectorAll('section')) group.hidden = !group.querySelector('a:not([hidden])');
    document.querySelector('#empty').hidden = !!sidebar.querySelector('a:not([hidden])');
});
filter.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) sidebar.querySelector('a:not([hidden])')?.click();
});
function highlight() {
    const page = location.pathname.split('/').at(-1) || 'index.html';
    const url = page + location.search + decodeURI(location.hash);
    const guides = Array.from(sidebar.querySelectorAll('.guide'));
    const current = guides.find(a => a.getAttribute('href') === url) ??
        guides.find(a => a.getAttribute('href') === page);
    for (const a of guides) {
        if (a === current) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
    }
    for (const a of sidebar.querySelectorAll('.route')) a.classList.toggle('selected', a.getAttribute('href') === url);
}
highlight();
window.addEventListener('hashchange', highlight);

for (const pre of document.querySelectorAll('pre')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy';
    button.textContent = '복사';
    button.addEventListener('click', async () => {
        const code = pre.querySelector('code');
        try {
            await navigator.clipboard.writeText(code.textContent.trimEnd());
            button.textContent = '복사됨';
        } catch {
            window.getSelection().selectAllChildren(code);
            button.textContent = '선택됨';
        }
        setTimeout(() => { button.textContent = '복사'; }, 1600);
    });
    pre.append(button);
}
