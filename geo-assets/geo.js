const get = id => document.getElementById(id);
const apiBase = document.querySelector('meta[name=game-api]')?.content || '';
const query = new URLSearchParams(location.search);
const mode = query.get('modo') || 'classic';
const code = query.get('sala') || '';
const isPublic = query.get('publica') === '1';
const modeNames = {classic:'Escondite clásico', race:'Carrera de pistas', daily:'Reto diario', streak:'Racha geográfica'};
const descriptions = {
  classic:'En cada ronda, un jugador se esconde y el otro intenta adivinar dónde está. Luego se intercambian los papeles.',
  race:'Todos reciben la misma pista. Marca el lugar en el mapa para sumar puntos según la distancia.',
  daily:'Una ubicación común para todos hoy. Tienes cinco intentos.',
  streak:'Acierta con cuatro intentos en dos minutos. El margen se reduce en cada ronda.',
};
const solo = ['daily','streak'].includes(mode);
const storage = 'geo:' + code;
let session = code ? JSON.parse(sessionStorage.getItem(storage) || 'null') : null;
let state, selection, map, marker, answer, panorama, lastPano, countries, preview;
let busy = false, polling = false, version = 0;
const canvas = get('world');
const ctx = canvas.getContext('2d');
const mapLayer = document.createElement('canvas');
mapLayer.width = canvas.width;
mapLayer.height = canvas.height;
const mapContext = mapLayer.getContext('2d');
const wrap = longitude => ((longitude + 180) % 360 + 360) % 360 - 180;
get('title').textContent = modeNames[mode] || 'Escondite Online';
get('intro').textContent = descriptions[mode] || '';
get('code').value = code;
get('create').textContent = solo ? 'Empezar' : isPublic ? 'Buscar partida pública' : 'Crear sala privada';
get('join').hidden = solo;

async function api(action, body, method='POST') {
  const headers = {};
  if (session?.token) headers.Authorization = session.token;
  const options = {method, headers};
  let url = apiBase + '/geo-api/' + action;
  if (method === 'GET') url += '?' + new URLSearchParams(body);
  else {
    headers['Content-Type'] = 'text/plain';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url,options);
  const output = await response.json();
  if (!response.ok) throw Error(output.error);
  return output;
}

async function act(action, data={}) {
  if (busy) return;
  busy = true;
  version++;
  try {
    const output = await api(action,{room:session?.room,...data});
    if (output.token) {
      session = {room:output.room,token:output.token};
      sessionStorage.setItem('geo:' + output.room, JSON.stringify(session));
      const url = new URL(location.href);
      url.searchParams.set('sala', output.room);
      url.searchParams.set('modo', output.mode);
      if (output.mode !== mode) {
        location.replace(url);
        return;
      }
      history.replaceState(null,'',url);
      get('error').textContent = '';
      render(output.state || await api('state',{room:output.room},'GET'));
      return;
    }
    get('error').textContent = '';
    if (output.preview) {
      preview = output.preview;
      render(state);
    } else {
      render(output);
    }
  } catch (error) { get('error').textContent = error.message; }
  finally { busy = false; }
}

async function refresh() {
  if (!session || polling || busy) return;
  const current = version;
  polling = true;
  try {
    const output = await api('state',{room:session.room},'GET');
    if (current === version && !busy) render(output);
  } catch (error) {
    if (current === version) get('error').textContent = error.message;
  } finally { polling = false; }
}

function choose(lat, lon) {
  if (state?.phase === 'hide') {
    preview = null;
    render(state);
  }
  selection = {lat,lon};
  get('lat').value = lat.toFixed(5);
  get('lon').value = lon.toFixed(5);
  if (marker) marker.setPosition({lat,lng:lon});
  paint();
}

function point(lon,lat) {
  return [(lon+180)/360*canvas.width,(90-lat)/180*canvas.height];
}

function drawWorld() {
  mapContext.fillStyle = '#c9e8f7';
  mapContext.fillRect(0,0,canvas.width,canvas.height);
  mapContext.strokeStyle = '#b7d6b3';
  mapContext.fillStyle = '#e5efdc';
  for (const polygon of countries) {
    mapContext.beginPath();
    for (const [lon,lat] of polygon) mapContext.lineTo(...point(lon,lat));
    mapContext.closePath();
    mapContext.fill();
    mapContext.stroke();
  }
}

function paint() {
  if (map || !countries) return;
  ctx.drawImage(mapLayer,0,0);
  for (const [location,color] of [[selection,'#125dcb'],[state?.target,'#da4336']]) {
    if (!location) continue;
    ctx.beginPath();
    ctx.arc(...point(location.lon,location.lat),7,0,2*Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

canvas.onclick = event => {
  const box = canvas.getBoundingClientRect();
  choose(90 - (event.clientY-box.top)/box.height*180,
         (event.clientX-box.left)/box.width*360-180);
};

function streetView(panoId, pov) {
  const box = get('panorama');
  box.hidden = !panoId || !map;
  if (box.hidden) {
    lastPano = null;
    return;
  }
  if (panoId === lastPano) return;
  if (!panorama) {
    panorama = new google.maps.StreetViewPanorama(box,{
      addressControl:false, fullscreenControl:true, visible:true
    });
    panorama.addListener('status_changed', () => {
      const loaded = panorama.getStatus() === google.maps.StreetViewStatus.OK;
      if (state.phase === 'hide') get('confirmStreet').disabled = !loaded;
      if (!loaded) get('error').textContent = 'No se pudo abrir la vista de Google.';
    });
  }
  lastPano = panoId;
  if (state.phase === 'hide') get('confirmStreet').disabled = true;
  panorama.setPov(pov || {heading:0, pitch:0});
  panorama.setPano(panoId);
}

async function googleMap() {
  const conf = await api('config',{},'GET');
  if (mode === 'classic' && !conf.streetView) {
    get('streetMode').textContent = 'Street View está pendiente de configurar. Esta sala usa ubicaciones y pistas escritas.';
    get('streetMode').hidden = false;
  }
  if (!conf.mapsKey) return;
  await new Promise((resolve,reject) => {
    const script = document.createElement('script');
    window.readyGoogle = resolve;
    window.gm_authFailure = reject;
    script.async = true;
    script.onerror = reject;
    script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
      key:conf.mapsKey, callback:'readyGoogle', loading:'async', language:'es'
    });
    document.head.append(script);
  });
  const box = get('googleMap');
  if (get('play').hidden) await new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (!get('play').hidden) { observer.disconnect(); resolve(); }
    });
    observer.observe(get('play'),{attributes:true,attributeFilter:['hidden']});
  });
  box.hidden = false;
  map = new google.maps.Map(box, {center:{lat:18,lng:0},zoom:2,streetViewControl:false,
     mapTypeControl:false, clickableIcons:false});
  marker = new google.maps.Marker({map,title:'Tu selección'});
  answer = new google.maps.Marker({map,label:'✓',title:'Ubicación correcta'});
  map.addListener('click', event => choose(event.latLng.lat(),wrap(event.latLng.lng())));
  get('world').hidden = true;
  get('attribution').hidden = true;
  if (state) render(state);
}

function render(current) {
  if (state && (state.round !== current.round || state.phase === 'hide' && current.phase !== 'hide')) {
    preview = null;
    selection = null;
    get('lat').value = get('lon').value = '';
    marker?.setPosition(null);
  }
  const updatePlaces = current.phase === 'hide' && state?.phase !== 'hide';
  state = current;
  const {phase,player,hider,round,count,target,seconds} = state;
  get('lobby').hidden = true;
  get('game').hidden = false;
  get('inviteArea').hidden = solo || phase !== 'lobby';
  get('invite').value = location.href;
  get('start').hidden = phase !== 'lobby' || player !== 0;
  get('start').disabled = count < 2;
  const chooseStreet = phase === 'hide' && player === hider && state.streetView;
  get('hide').hidden = phase !== 'hide' || player !== hider || state.streetView;
  get('previewStreet').hidden = !chooseStreet;
  get('previewStreet').disabled = !map;
  get('confirmStreet').hidden = !chooseStreet;
  get('confirmStreet').disabled = !preview || !map || !panorama ||
    panorama.getStatus() !== google.maps.StreetViewStatus.OK;
  if (updatePlaces && state.places.length) {
    get('place').replaceChildren(...state.places.map((name,index) => new Option(name,index)));
  }
  get('play').hidden = !chooseStreet && !['guess','end'].includes(phase) &&
    !(phase === 'wait' && player !== hider);
  get('guess').hidden = chooseStreet;
  get('guess').disabled = phase !== 'guess';
  get('clue').textContent = chooseStreet
    ? 'Marca un punto en el mapa y ábrelo en Street View. Explora las calles y confirma la vista en la que quieres esconderte.'
    : state.pano ? 'Explora esta ubicación y marca tu respuesta en el mapa.' : state.clue || '';
  get('attempts').textContent = state.attempts.map((pick,i) => 'Intento ' + (i+1) + ' · ' + pick.km + ' km').join('   |   ');
  get('status').textContent = {
    lobby:count+' de 8 jugadores · Se necesitan al menos dos para empezar.',
    hide:player===hider?'Elige dónde esconderte.':'Esperando a quien se esconde.',
    guess:'Ronda '+round+' · '+(state.limit-state.attempts.length)+' intentos'+(seconds===null?'':' · '+seconds+' s'),
    wait:'Esperando al resto de jugadores.',
    end:'Ronda '+round+' terminada.',
  }[phase];
  get('scores').textContent = state.scores.map((value,i) =>
    (player===i?'Tú':'Jugador '+(i+1))+' · '+value.toLocaleString('es')+' puntos').join('  |  ');
  get('result').textContent = target ? 'Ubicación: '+target.name : '';
  get('location').hidden = !target;
  if (target) {
    get('location').href = 'https://www.google.com/maps/search/?' + new URLSearchParams({
      api:'1', query:target.lat+','+target.lon
    });
  }
  answer?.setPosition(target ? {lat:target.lat,lng:target.lon} : null);
  get('next').hidden = !(phase==='end' && state.canContinue && player===0);
  streetView(chooseStreet ? preview?.pano : state.pano, state.pov);
  paint();
}

get('create').onclick = () => act('create',{mode,public:isPublic});
get('join').onsubmit = event => {
  event.preventDefault();
  act('join',{room:get('code').value.trim().toLowerCase()});
};
get('start').onclick = () => act('start');
get('hide').onsubmit = event => { event.preventDefault(); act('hide',{place:Number(get('place').value)}); };
get('next').onclick = () => act('next');
function mapSelection() {
  const lat = get('lat'), lon = get('lon');
  if (!lat.value || !lon.value || !lat.reportValidity() || !lon.reportValidity()) {
    get('error').textContent = 'Marca una ubicación válida en el mapa.';
    return null;
  }
  return {lat:Number(lat.value), lon:Number(lon.value)};
}

get('guess').onclick = () => {
  const selected = mapSelection();
  if (selected) {
    choose(selected.lat,selected.lon);
    act('guess',selection);
  }
};
get('previewStreet').onclick = () => {
  const selected = mapSelection();
  if (selected) act('preview',selected);
};
get('confirmStreet').onclick = () => {
  if (!panorama || panorama.getStatus() !== google.maps.StreetViewStatus.OK) return;
  const {heading,pitch} = panorama.getPov();
  act('hide',{pano:panorama.getPano(),heading:(heading+360)%360,pitch});
};
get('copy').onclick = async () => {
  get('invite').select();
  try { await navigator.clipboard.writeText(get('invite').value); }
  catch { get('error').textContent = 'Copia el enlace seleccionado.'; }
};

fetch('geo-assets/world.json').then(response => response.json()).then(data => {
  countries = data;
  drawWorld();
  paint();
}).catch(() => { get('error').textContent = 'No se pudo cargar el mapa local.'; });
googleMap().catch(() => {
  if (mode === 'classic') {
    get('streetMode').textContent = 'No se pudo cargar Google Maps en este navegador.';
    get('streetMode').hidden = false;
  }
});
refresh();
if (!solo) setInterval(() => {
  if (!document.hidden) refresh();
}, 4200);
if (mode === 'streak') setInterval(() => {
  if (state?.phase !== 'guess' || !Number.isFinite(state.seconds)) return;
  state.seconds = Math.max(0,state.seconds-1);
  if (state.seconds === 0) refresh();
  else get('status').textContent = 'Ronda ' + state.round + ' · ' +
    (state.limit-state.attempts.length) + ' intentos · ' + state.seconds + ' s';
},1000);
