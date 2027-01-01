const $=i=>document.getElementById(i);
const c=$('copy');c.addEventListener('click',async()=>{const o=c.textContent;if(c.dataset.busy)return;c.dataset.busy=1;try{await navigator.clipboard.writeText($('c').textContent);c.textContent=c.dataset.ok}catch{getSelection().selectAllChildren($('c'));c.textContent=c.dataset.sel}setTimeout(()=>{c.textContent=o;delete c.dataset.busy},1600)});
const v=document.querySelector('video'),p=$('play'),f=$('full');let held=matchMedia('(prefers-reduced-motion: reduce)').matches;
const wide=[v.getAttribute('src'),v.poster],q=matchMedia('(max-width:600px)');
const pick=()=>{const[s,i]=q.matches?[v.dataset.phone,v.dataset.phonePoster]:wide;if(v.getAttribute('src')===s)return;const on=!v.paused;v.poster=i;v.src=s;if(on)v.play().catch(()=>{})};pick();q.addEventListener('change',pick);
const label=()=>p.textContent=v.paused?p.dataset.play:p.dataset.pause;v.addEventListener('play',label);v.addEventListener('pause',label);
p.addEventListener('click',()=>{held=!v.paused;v.paused?v.play().catch(()=>{}):v.pause()});
f.addEventListener('click',()=>{if(v.requestFullscreen)v.requestFullscreen().catch(()=>{});else if(v.webkitEnterFullscreen)v.webkitEnterFullscreen()});
new IntersectionObserver(e=>{e[0].isIntersecting?held||v.play().catch(()=>{}):v.pause()},{threshold:.35}).observe(v);
