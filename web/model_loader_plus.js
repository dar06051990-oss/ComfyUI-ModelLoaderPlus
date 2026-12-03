import { app } from '../../scripts/app.js';
import { api } from '../../scripts/api.js';

const CONFIG = {
    CheckpointLoaderPlus: {kind: 'checkpoints', widget: 'ckpt_name', title: 'Checkpoint Manager'},
    DiffusionModelLoaderPlus: {kind: 'diffusion_models', widget: 'unet_name', title: 'Diffusion Model Manager'},
    LoraLoaderPlus: {kind: 'loras', widget: 'lora_name', title: 'LoRA Manager'},
    LoraLoaderModelOnlyPlus: {kind: 'loras', widget: 'lora_name', title: 'LoRA Manager'},
};
const PREFIX = 'shadar_mlp_';
const lists = new Map();
const pending = new Map();
let activeDialog = null;

function el(tag, styles = {}, text = '') {
    const e = document.createElement(tag);
    Object.assign(e.style, styles);
    if (text !== '') e.textContent = text;
    return e;
}
function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(PREFIX + key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch {}
}
function button(text, title = '') {
    const b = el('button', {background:'#444', color:'#eee', border:'1px solid #555', borderRadius:'4px', padding:'6px 10px', cursor:'pointer', font:'inherit'}, text);
    b.type = 'button'; b.title = title; return b;
}
function url(route, config, name) {
    const params = new URLSearchParams({kind:config.kind});
    if (name !== undefined) params.set('name', name);
    return `/modelloaderplus/${route}?${params}`;
}
async function getModels(config, refresh = false) {
    const key = config.kind;
    if (pending.has(key)) return pending.get(key);
    if (!refresh && lists.has(key)) return lists.get(key);
    const p = (async () => {
        const res = await api.fetchApi(url('models', config), {cache:'no-store'});
        if (!res.ok) throw new Error(`Model scan failed (HTTP ${res.status})`);
        const payload = await res.json();
        if (!Array.isArray(payload.models)) throw new Error('Invalid model list');
        lists.set(key, payload.models);
        return payload.models;
    })();
    pending.set(key, p);
    try { return await p; } finally { pending.delete(key); }
}
function sizeText(n) {
    return n >= 1024**3 ? `${(n/1024**3).toFixed(2)} GB` : `${(n/1024**2).toFixed(1)} MB`;
}
function update(node, widget, name) {
    const graph = node.graph || app.graph;
    if (widget.value === name) return;
    graph?.beforeChange?.();
    try {
        if (typeof widget.setValue === 'function') {
            widget.setValue(name, {node, canvas:app.canvas});
        } else {
            const previous = widget.value;
            widget.value = name;
            widget.callback?.(name, app.canvas, node, app.canvas?.graph_mouse);
            node.onWidgetChanged?.(widget.name, name, previous, widget);
            graph?.incrementVersion?.();
        }
        node.setDirtyCanvas?.(true, true);
        graph?.setDirtyCanvas?.(true, true);
    } finally {
        graph?.afterChange?.(node);
    }
}
// Warm only visible video cards. Two background loads at a time; hover never waits.
function videoPreloader(grid) {
    const entries = new Map(), queue = new Set(), loading = new Set();
    let disposed = false;
    function finish(entry) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        loading.delete(entry);
        if (!disposed) pump();
    }
    function release(entry) {
        queue.delete(entry);
        entry.video.pause();
        entry.video.removeAttribute('src');
        entry.video.preload = 'none';
        entry.video.load();
        entry.started = false;
        finish(entry);
    }
    function start(entry, urgent = false) {
        queue.delete(entry);
        if (entry.started || disposed) return;
        entry.started = true;
        entry.video.preload = 'auto';
        entry.video.src = entry.item.preview_url;
        if (!urgent) {
            loading.add(entry);
            entry.timer = setTimeout(() => {
                // A slow file must not block the rest of the library.
                if (!entry.hovered && !entry.focused) release(entry);
                else finish(entry);
            }, 6000);
        }
        entry.video.load();
    }
    function pump() {
        while (!disposed && loading.size < 2 && queue.size) {
            const entry = queue.values().next().value;
            queue.delete(entry);
            if (entry.visible && !entry.started) start(entry);
        }
    }
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(changes => {
        for (const change of changes) {
            const entry = entries.get(change.target);
            if (!entry) continue;
            entry.visible = change.isIntersecting;
            if (entry.visible) {
                if (entry.item.poster_url && !entry.video.poster) entry.video.poster = entry.item.poster_url;
                if (!entry.started) queue.add(entry);
            } else {
                entry.hovered = false;
                entry.focused = false;
                release(entry);
                entry.video.removeAttribute('poster');
            }
        }
        pump();
    }, {root:grid, threshold:0.01}) : null;
    return {
        add(card, video, item) {
            const entry = {card, video, item, visible:false, started:false, hovered:false, focused:false, timer:null};
            entries.set(card, entry);
            video.addEventListener('loadeddata', () => {
                if (!entry.started) return;
                // Keep the decoded frame; let the browser decide how much more to buffer.
                video.preload = 'metadata';
                finish(entry);
            });
            video.addEventListener('error', () => {
                finish(entry);
                if (entry.started) video.style.visibility = item.poster_url ? 'visible' : 'hidden';
            });
            const play = () => {
                if (disposed) return;
                if (item.poster_url && !video.poster) video.poster = item.poster_url;
                video.style.visibility = 'visible';
                start(entry, true);
                video.play()?.catch(() => {});
            };
            const pause = () => { if (!entry.hovered && !entry.focused) video.pause(); };
            card.addEventListener('pointerenter', () => { entry.hovered = true; play(); });
            card.addEventListener('pointerleave', () => { entry.hovered = false; pause(); });
            card.addEventListener('focusin', () => { entry.focused = true; play(); });
            card.addEventListener('focusout', e => { if (!card.contains(e.relatedTarget)) { entry.focused = false; pause(); } });
            observer?.observe(card);
        },
        dispose() {
            disposed = true;
            observer?.disconnect();
            queue.clear();
            for (const entry of entries.values()) release(entry);
            entries.clear();
        },
    };
}
function releaseVideos(root) {
    root.querySelectorAll('video').forEach(v => {v.pause(); v.removeAttribute('src'); v.load();});
}
function previewMedia(item, styles, hoverTarget = null, preloader = null) {
    if (item.preview_type !== 'video') {
        const image = el('img', styles);
        image.loading = 'lazy'; image.src = item.preview_url;
        image.onerror = () => image.remove();
        return image;
    }
    const video = el('video', styles);
    video.muted = true; video.defaultMuted = true;
    video.playsInline = true; video.loop = true;
    video.preload = hoverTarget ? 'none' : 'metadata';
    if (hoverTarget && preloader) {
        preloader.add(hoverTarget, video, item);
    } else {
        if (item.poster_url) video.poster = item.poster_url;
        video.src = item.preview_url;
        video.controls = true;
        video.addEventListener('error', () => {
            if (item.poster_url) {
                const image = el('img', styles); image.src = item.poster_url;
                image.onerror = () => image.remove(); video.replaceWith(image);
            } else video.remove();
        }, {once:true});
    }
    return video;
}
function infoDialog(item, config, parent) {
    const overlay = el('div', {position:'fixed', inset:'0', zIndex:'100010', background:'#000b', display:'grid', placeItems:'center', padding:'20px'});
    const panel = el('div', {width:'820px', maxWidth:'95vw', maxHeight:'88vh', overflow:'auto', background:'#222', border:'1px solid #555', borderRadius:'8px', color:'#ddd', font:'13px Arial,sans-serif', padding:'16px', boxShadow:'0 10px 40px #000a'});
    const header = el('div',{display:'flex', alignItems:'center', gap:'12px', marginBottom:'12px'});
    header.append(el('strong',{fontSize:'16px', flex:'1', overflowWrap:'anywhere'},item.title));
    const close = button('✕','Close information'); header.append(close); panel.append(header);
    const content = el('div',{display:'flex', gap:'15px', flexWrap:'wrap'});
    const details = el('div',{flex:'1', minWidth:'240px', overflowWrap:'anywhere'});
    for (const [label,value] of [['Filename',item.name],['File size',sizeText(item.size)],['Modified',new Date(item.mtime*1000).toLocaleString()]]) {
        const row = el('div',{padding:'7px 0',borderBottom:'1px solid #444'});
        row.append(el('span',{color:'#999'},label+': '),document.createTextNode(value)); details.append(row);
    }
    const metadata = el('div',{paddingTop:'12px'},'Reading metadata…'); details.append(metadata); content.append(details);
    if (item.preview_url) content.append(previewMedia(item,{width:'240px',maxWidth:'100%',maxHeight:'360px',objectFit:'contain',alignSelf:'start',background:'#111',borderRadius:'6px'}));
    panel.append(content); overlay.append(panel); parent.append(overlay);
    const closeInfo=()=>{releaseVideos(overlay);overlay.remove();};
    close.onclick=closeInfo; overlay.onclick=e=>{if(e.target===overlay)closeInfo();};
    (async()=>{
        try {
            const res=await api.fetchApi(url('info',config,item.name));
            if(!res.ok)throw new Error(`HTTP ${res.status}`);
            const {metadata:meta={}}=await res.json(); metadata.replaceChildren();
            const description=meta.description || meta['modelspec.description'] || meta.civitai_description || meta.notes;
            if(description){metadata.append(el('strong',{},'Description'),el('div',{whiteSpace:'pre-wrap',padding:'8px',background:'#191919',borderRadius:'4px',margin:'6px 0 12px'},String(description).replace(/<[^>]*>/g,' ')));}
            const entries=Object.entries(meta);
            if(!entries.length){metadata.append(el('div',{color:'#999'},'No metadata available.'));return;}
            const detailsEl=el('details'); detailsEl.append(el('summary',{cursor:'pointer',color:'#9bc7ed'},`Metadata (${entries.length})`));
            for(const [key,value] of entries){const row=el('div',{borderBottom:'1px solid #444',padding:'6px 0'});row.append(el('strong',{color:'#aaa',display:'block'},key),el('div',{whiteSpace:'pre-wrap',maxHeight:'160px',overflow:'auto'},String(value)));detailsEl.append(row);}
            metadata.append(detailsEl);
        }catch(e){metadata.textContent=`Metadata unavailable: ${e.message}`;}
    })();
}

function openManager(node, widget, config) {
    activeDialog?.close();
    const key=config.kind;
    let category=read(key+'_category','@all');
    let favorites=new Set(Array.isArray(read(key+'_favorites',[]))?read(key+'_favorites',[]):[]);
    let cardSize=read('card_size','M');
    if(!['S','M','L','List'].includes(cardSize))cardSize='M';
    let sort=read('sort','name');
    let models=[], requestId=0, closed=false, ready=false, preloader=null;
    const controller=new AbortController(), signal=controller.signal;
    const root=el('div',{position:'fixed',inset:'0',zIndex:'100000',background:'#0006',display:'grid',placeItems:'center',pointerEvents:'auto'});
    const panel=el('div',{position:'absolute',top:'50%',left:'50%',transform:'translate(-50%, -50%)',width:'1000px',height:'700px',maxWidth:'95vw',maxHeight:'90vh',minWidth:'360px',minHeight:'240px',background:'#2b2b2b',color:'#eee',border:'1px solid #444',borderRadius:'8px',boxShadow:'0 12px 50px #000b',display:'flex',flexDirection:'column',overflow:'hidden',font:'13px Arial,sans-serif',resize:'both'});
    const header=el('div',{display:'flex',alignItems:'center',gap:'8px',padding:'10px 12px',borderBottom:'1px solid #444',background:'#333',flexWrap:'wrap',cursor:'grab'});
    header.append(el('strong',{fontSize:'16px',marginRight:'auto',pointerEvents:'none'},config.title));
    const search=el('input',{width:'180px',padding:'6px 9px',color:'#eee',background:'#222',border:'1px solid #555',borderRadius:'4px',font:'inherit'});search.placeholder='Search…';search.type='search';
    const everywhere=el('input');everywhere.type='checkbox';everywhere.checked=read('everywhere',false);
    const searchAll=el('label',{display:'flex',alignItems:'center',gap:'4px',color:'#aaa',cursor:'pointer'});searchAll.append(everywhere,document.createTextNode('everywhere'));
    const refresh=button('⟳','Refresh model library');
    const sortEl=el('select',{background:'#222',color:'#ddd',border:'1px solid #555',borderRadius:'4px',padding:'6px',font:'inherit'});
    for(const [value,title] of [['name','Name'],['new','Newest'],['size','Size']]){const opt=el('option',{},title);opt.value=value;sortEl.append(opt);}sortEl.value=sort;
    const sizes=el('div',{display:'flex',gap:'2px'}), sizeButtons={};
    for(const s of ['List','S','M','L']){const b=button(s==='List'?'≡':s,s==='List'?'List view':`${s} cards`);b.style.padding='6px 8px';b.onclick=()=>{cardSize=s;write('card_size',s);render();};sizes.append(b);sizeButtons[s]=b;}
    const closeBtn=button('✕','Close manager');closeBtn.style.background='#a33';
    header.append(search,searchAll,sortEl,refresh,sizes,closeBtn);panel.append(header);
    const body=el('div',{display:'flex',flex:'1',minHeight:'0',overflow:'hidden'});
    const sidebar=el('div',{width:'200px',maxWidth:'32%',flexShrink:'0',background:'#222',borderRight:'1px solid #444',overflowY:'auto',padding:'10px 0'});
    const main=el('div',{flex:'1',minWidth:'0',display:'flex',flexDirection:'column',overflow:'hidden'});
    const status=el('div',{padding:'9px 14px',color:'#aaa',fontSize:'12px',borderBottom:'1px solid #444'},'Loading…');
    const grid=el('div',{display:'grid',padding:'14px',overflowY:'auto',alignContent:'start',alignItems:'start',flex:'1',minHeight:'0',gridAutoRows:'max-content'});
    main.append(status,grid);body.append(sidebar,main);panel.append(body);
    const footer=el('div',{padding:'8px 14px',color:'#aaa',borderTop:'1px solid #444',fontSize:'12px',overflowWrap:'anywhere'},`Selected: ${widget.value || 'None'}`);panel.append(footer);
    root.append(panel);document.body.append(root);
    const close=()=>{if(closed)return;closed=true;controller.abort();preloader?.dispose();releaseVideos(root);root.remove();if(activeDialog?.close===close)activeDialog=null;};
    activeDialog={close,node};closeBtn.onclick=close;
    root.onclick=e=>{if(e.target===root)close();};
    // Prevent graph hotkeys while typing or interacting with the manager.
    root.addEventListener('keydown',e=>{if(e.key==='Escape'){const info=root.querySelector(':scope > div + div');if(info){releaseVideos(info);info.remove();}else close();}e.stopPropagation();},{signal});
    root.addEventListener('keyup',e=>e.stopPropagation(),{signal});
    let drag;
    header.addEventListener('pointerdown',e=>{
        if(e.button!==0||e.target.closest('button,input,select,label'))return;
        const rect=panel.getBoundingClientRect();panel.style.transform='none';panel.style.left=`${rect.left}px`;panel.style.top=`${rect.top}px`;
        drag={x:e.clientX,y:e.clientY,left:rect.left,top:rect.top};header.setPointerCapture?.(e.pointerId);header.style.cursor='grabbing';e.preventDefault();
    },{signal});
    header.addEventListener('pointermove',e=>{if(!drag)return;panel.style.left=`${Math.max(0,Math.min(innerWidth-100,drag.left+e.clientX-drag.x))}px`;panel.style.top=`${Math.max(0,Math.min(innerHeight-40,drag.top+e.clientY-drag.y))}px`;},{signal});
    const stopDrag=()=>{drag=null;header.style.cursor='grab';};header.addEventListener('pointerup',stopDrag,{signal});header.addEventListener('pointercancel',stopDrag,{signal});
    const select=item=>{if(closed)return;try{update(node,widget,item.name);close();}catch(e){status.textContent=`Could not select model: ${e.message}`;}};
    function renderSidebar(){
        sidebar.replaceChildren();
        const folders=[...new Set(models.map(m=>m.category))].sort((a,b)=>a.localeCompare(b));
        const entries=[['@all','All models'],['@favorites','★ Favorites'],...folders.map(f=>['folder:'+f,f||'Root folder'])];
        if(!entries.some(([v])=>v===category))category='@all';
        for(const [value,label] of entries){const b=el('button',{display:'block',width:'100%',padding:'8px 14px',textAlign:'left',border:'0',background:category===value?'#444':'transparent',color:category===value?'#fff':'#aaa',cursor:'pointer',font:'inherit',overflowWrap:'anywhere'},label);b.type='button';b.onclick=()=>{category=value;write(key+'_category',value);renderSidebar();grid.scrollTop=0;render();};sidebar.append(b);}
    }
    function render(){
        if(!ready)return;
        const scroll=grid.scrollTop;preloader?.dispose();grid.replaceChildren();preloader=videoPreloader(grid);
        for(const [s,b] of Object.entries(sizeButtons))b.style.background=cardSize===s?'#666':'#333';
        const listMode=cardSize==='List';const widths={S:'130px',M:'180px',L:'240px'};
        grid.style.gridTemplateColumns=listMode?'1fr':`repeat(auto-fill, minmax(min(100%, ${widths[cardSize]}), 1fr))`;grid.style.gap=listMode?'0':'12px';
        const query=search.value.trim().toLowerCase();
        let visible=models.filter(m=>{
            const inCategory=category==='@all'||(category==='@favorites'?favorites.has(m.name):category==='folder:'+m.category);
            return (inCategory||(query&&everywhere.checked))&&(!query||m.name.toLowerCase().includes(query));
        });
        visible.sort((a,b)=>sort==='new'?b.mtime-a.mtime:sort==='size'?b.size-a.size:a.title.localeCompare(b.title));
        status.textContent=`${visible.length} of ${models.length} models`;
        if(!visible.length)grid.append(el('div',{color:'#aaa',padding:'20px'},'No models found.'));
        const frag=document.createDocumentFragment();
        for(const item of visible){
            const selected=item.name===widget.value;
            const card=el('div',{display:'flex',flexDirection:listMode?'row':'column',alignItems:listMode?'center':'stretch',gap:listMode?'8px':'0',minWidth:'0',cursor:'pointer',overflow:'hidden',background:selected?'#303b35':listMode?'transparent':'#2a2e35',border:listMode?'0':`1px solid ${selected?'#4c9868':'#444'}`,borderBottom:listMode?'1px solid #444':undefined,borderRadius:listMode?'0':'6px',padding:listMode?'7px 10px':'0'});
            card.tabIndex=0;card.setAttribute('role','button');card.title=item.name;card.onclick=()=>select(item);card.onkeydown=e=>{if(e.target===card&&(e.key==='Enter'||e.key===' ')){e.preventDefault();select(item);}};
            const star=button(favorites.has(item.name)?'★':'☆','Toggle favorite');star.style.color=favorites.has(item.name)?'#ffd700':'#ccc';
            star.onclick=e=>{e.stopPropagation();if(favorites.has(item.name))favorites.delete(item.name);else favorites.add(item.name);write(key+'_favorites',[...favorites]);render();};
            const info=button('⚙','Model information');info.onclick=e=>{e.stopPropagation();infoDialog(item,config,root);};
            const label=el('div',{padding:listMode?'0':'8px',minWidth:'0',flex:'1',background:listMode?'transparent':'#0003'});
            label.append(el('div',{fontSize:'12px',fontWeight:'bold',overflowWrap:'anywhere',lineHeight:'1.3'},item.title));
            if(item.category)label.append(el('div',{fontSize:'11px',color:'#8aa',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',marginTop:'3px'},item.category));
            label.append(el('div',{color:'#aaa',fontSize:'11px',marginTop:'3px'},sizeText(item.size)));
            if(listMode){if(item.preview_type==='video')label.append(el('span',{color:'#9bc7ed',fontSize:'10px'},'▶ VIDEO'));card.append(label,info,star);}else{
                const preview=el('div',{width:'100%',aspectRatio:'1 / 1',background:'#17191d',position:'relative',display:'grid',placeItems:'center',color:'#737982',fontSize:'12px'},item.preview_type==='video'?'▶ Video preview':'No preview');
                if(item.preview_url){preview.append(previewMedia(item,{position:'absolute',inset:'0',width:'100%',height:'100%',objectFit:'cover'},card,preloader));}
                if(item.preview_type==='video')preview.append(el('span',{position:'absolute',bottom:'6px',right:'6px',color:'#eee',background:'#000a',padding:'3px 6px',borderRadius:'4px',pointerEvents:'none'},'▶ VIDEO'));
                for(const [b,side] of [[info,'left'],[star,'right']]){Object.assign(b.style,{position:'absolute',top:'6px',[side]:'6px',padding:'0',width:'26px',height:'26px',borderRadius:'50%',background:'#000a',border:'0',zIndex:'2'});preview.append(b);}card.append(preview,label);
            }
            frag.append(card);
        }
        grid.append(frag);grid.scrollTop=scroll;
    }
    async function load(refreshing=false){
        const id=++requestId;refresh.disabled=true;status.textContent='Loading models…';
        try{const data=await getModels(config,refreshing);if(closed||id!==requestId)return;models=data;ready=true;renderSidebar();render();}
        catch(e){if(!closed&&id===requestId)status.textContent=e.message;}
        finally{if(!closed&&id===requestId)refresh.disabled=false;}
    }
    search.oninput=()=>{grid.scrollTop=0;render();};everywhere.onchange=()=>{write('everywhere',everywhere.checked);render();};sortEl.onchange=()=>{sort=sortEl.value;write('sort',sort);render();};refresh.onclick=()=>load(true);
    load();search.focus();
}

// Keep the original COMBO object. The renderer is entirely ComfyUI's own.
const hookedWidgets = new WeakSet();
function setupSelector(node, config) {
    const widget = node.widgets?.find(w => w.name === config.widget);
    if (!widget || hookedWidgets.has(widget)) return;
    hookedWidgets.add(widget);
    const open = () => {
        if (widget.disabled || widget.computedDisabled || app.canvas?.read_only) return;
        openManager(node, widget, config);
    };
    // Modern LiteGraph supports a per-widget pointer hook before converting
    // legacy widget objects into concrete ComboWidget instances.
    const previousPointer = widget.onPointerDown;
    widget.onPointerDown = function(pointer, owner, canvas) {
        if (!pointer || (owner && owner !== node)) {
            return previousPointer?.apply(this, arguments) ?? false;
        }
        pointer.onClick = open;
        const previousFinally = pointer.finally;
        pointer.finally = () => {
            previousFinally?.();
            if (canvas?.node_widget?.[1] === widget) canvas.node_widget = null;
        };
        return true;
    };
    // Also cover frontends which dispatch a native widget's onClick directly.
    widget.onClick = open;
}
app.registerExtension({
    name:'ShaDar.ModelLoaderPlus',
    async beforeRegisterNodeDef(nodeType,nodeData){
        const config=CONFIG[nodeData.name];if(!config)return;
        const created=nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated=function(...args){const result=created?.apply(this,args);setupSelector(this,config);return result;};
        const configured=nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure=function(...args){const result=configured?.apply(this,args);setupSelector(this,config);return result;};
        const removed=nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved=function(...args){if(activeDialog?.node===this)activeDialog.close();return removed?.apply(this,args);};
    },
});
