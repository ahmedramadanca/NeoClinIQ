(() => {
  const media = window.matchMedia('(max-width: 760px)');
  document.querySelectorAll('.nc-site-header .nc-global-nav').forEach((nav, i) => {
    nav.querySelectorAll('a').forEach(a => {
      if (a.getAttribute('href') === location.pathname && !a.hash) a.setAttribute('aria-current','page');
    });
    nav.id ||= 'nc-inner-navigation-' + (i + 1);
    const disclosure = nav.closest('details.nc-mobile-disclosure');
    let toggle = nav.parentElement.querySelector('.nc-mobile-menu-toggle');
    if (!toggle) {
      toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'nc-mobile-menu-toggle';
      toggle.textContent = 'Menu';
      nav.before(toggle);
    }
    toggle.setAttribute('aria-controls', nav.id);
    const setOpen = (open) => {
      if (disclosure) disclosure.open = media.matches ? open : false;
      nav.dataset.ncMobileCollapsed = String(media.matches && !open);
      toggle.setAttribute('aria-expanded', String(media.matches ? open : true));
      if (!open) nav.querySelectorAll('details[open]').forEach(item => { item.open = false; });
    };
    const sync = () => setOpen(!media.matches);
    if (toggle.tagName === 'BUTTON') {
      toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
    }
    if (disclosure) {
      disclosure.addEventListener('toggle', () => {
        if (!media.matches) {
          if (disclosure.open) disclosure.open = false;
          return;
        }
        nav.dataset.ncMobileCollapsed = String(!disclosure.open);
        toggle.setAttribute('aria-expanded', String(disclosure.open));
      });
    }
    nav.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !media.matches) return;
      setOpen(false);
      toggle.focus();
    });
    if (media.addEventListener) media.addEventListener('change', sync);
    else media.addListener(sync);
    sync();
  });
})();
