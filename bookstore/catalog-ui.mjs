const search=document.querySelector('#search');
const series=document.querySelector('#series');
const cards=[...document.querySelectorAll('[data-book]')];
const result=document.querySelector('#result');
function update(){const q=search.value.trim().toLowerCase();let n=0;for(const card of cards){card.hidden=!(card.dataset.book.toLowerCase().includes(q)&&(!series.value||card.dataset.series===series.value));if(!card.hidden)n++}result.textContent=n+' of '+cards.length+' volumes';document.querySelector('#empty').hidden=n!==0}
search.addEventListener('input',update);series.addEventListener('change',update);update();
