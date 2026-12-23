(()=>{
  const media=window.matchMedia('(max-width:760px)');
  document.querySelectorAll('.nc-global-nav').forEach((nav,i)=>{
    if(nav.dataset.ncUnifiedBound)return;
    nav.dataset.ncUnifiedBound='true';
    const groups=[...nav.querySelectorAll('details')];
    const closeGroups=()=>groups.forEach(d=>d.open=false);
    groups.forEach(d=>d.addEventListener('toggle',()=>{if(d.open)groups.forEach(x=>{if(x!==d)x.open=false})}));
    nav.querySelectorAll('a').forEach(a=>{
      if(new URL(a.href,location.href).pathname===location.pathname&&!a.hash)a.setAttribute('aria-current','page');
    });
    nav.addEventListener('click',e=>{if(e.target.closest('a'))closeGroups()});
    document.addEventListener('pointerdown',e=>{if(!nav.contains(e.target))closeGroups()});

    const inner=nav.closest('.nc-site-header');
    const disclosure=nav.closest('details.nc-mobile-disclosure');
    let toggle=inner&&inner.querySelector('.nc-mobile-menu-toggle');
    const setOpen=open=>{
      const mobile=media.matches;
      if(disclosure)disclosure.open=mobile?open:false;
      nav.dataset.ncMobileCollapsed=String(mobile&&!open);
      if(toggle)toggle.setAttribute('aria-expanded',String(mobile?open:true));
      if(!open)closeGroups();
    };

    if(inner){
      nav.id||='nc-unified-navigation-'+(i+1);
      if(!toggle){
        toggle=document.createElement('button');
        toggle.type='button';
        toggle.className='nc-mobile-menu-toggle';
        toggle.textContent='Menu';
        nav.before(toggle);
      }
      toggle.setAttribute('aria-controls',nav.id);
      if(toggle.tagName==='BUTTON'){
        toggle.addEventListener('click',()=>setOpen(toggle.getAttribute('aria-expanded')!=='true'));
      }
      if(disclosure){
        disclosure.addEventListener('toggle',()=>{
          if(!media.matches){
            if(disclosure.open)disclosure.open=false;
            return;
          }
          nav.dataset.ncMobileCollapsed=String(!disclosure.open);
          toggle.setAttribute('aria-expanded',String(disclosure.open));
          if(!disclosure.open)closeGroups();
        });
      }
      const sync=()=>setOpen(!media.matches);
      if(media.addEventListener)media.addEventListener('change',sync);else media.addListener(sync);
      sync();
      document.addEventListener('pointerdown',e=>{
        if(media.matches&&!inner.contains(e.target))setOpen(false);
      });
    }

    nav.addEventListener('keydown',e=>{
      if(e.key!=='Escape')return;
      const openGroup=groups.find(d=>d.open&&d.contains(document.activeElement));
      if(openGroup){
        openGroup.open=false;
        openGroup.querySelector('summary').focus();
        e.preventDefault();
        e.stopPropagation();
      }else if(toggle&&media.matches){
        setOpen(false);
        toggle.focus();
        e.preventDefault();
        e.stopPropagation();
      }else closeGroups();
    });
  });
})();
