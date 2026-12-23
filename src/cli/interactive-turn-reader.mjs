import {Transform} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';

// XI-IO SDK, input-framing only. This module never executes a submitted turn.
// Explicit <<< ... >>> (or /paste ... /end) works on all terminals. Bracketed-paste
// sequences are also supported when the host readline forwards the markers.
export const MAX_INTERACTIVE_TURN_BYTES = 65_536;

// Retain raw bracketed-paste boundaries *before* readline's TTY key parser strips
// ESC[200~ and ESC[201~. Pasted bytes never enter readline as intermediate lines.
export function createInteractiveInputStream(source,{maxBytes=MAX_INTERACTIVE_TURN_BYTES}={}) {
  if(!source || typeof source.pipe!=='function') throw new TypeError('INTERACTIVE_INPUT_STREAM_REQUIRED');
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1) throw new TypeError('INTERACTIVE_TURN_LIMIT_INVALID');
  const BEGIN='\x1b[200~',END='\x1b[201~';
  const decoder=new StringDecoder('utf8');
  let inPaste=false,match='',parts=[],size=0,oversize=false;
  const result=new Transform({
    transform(chunk,enc,done){
      try{for(const char of decoder.write(chunk)) consume(char);done();}
      catch(err){done(err);}
    },
    flush(done){
      try{
        for(const char of decoder.end()) consume(char);
        if(match){if(inPaste) append(match);else result.push(match);}
        if(inPaste) result.emit('paste-error','INTERACTIVE_PASTE_INCOMPLETE');
        done();
      }catch(err){done(err);}
    },
  });
  if(source.isTTY){
    result.isTTY=true;
    if(typeof source.setRawMode==='function')result.setRawMode=enabled=>{source.setRawMode(enabled);return result;};
  }
  const append=char=>{
    if(oversize)return;
    const count=Buffer.byteLength(char,'utf8');
    if(size+count>maxBytes){oversize=true;parts=[];return;}
    parts.push(char);size+=count;
  };
  const boundary=()=>{
    if(inPaste){
      if(oversize)result.emit('paste-error','INTERACTIVE_TURN_TOO_LARGE');
      else result.emit('paste',parts.join(''));
      parts=[];size=0;oversize=false;inPaste=false;
    }else {inPaste=true;parts=[];size=0;oversize=false;}
  };
  function consume(char){
    const target=inPaste?END:BEGIN;
    if(match){
      const candidate=match+char;
      if(target.startsWith(candidate)){
        match=candidate;
        if(match===target){match='';boundary();}
        return;
      }
      if(inPaste)for(const c of match)append(c);
      else result.push(match);
      match='';
      consume(char);
      return;
    }
    if(char==='\x1b'){match=char;return;}
    if(inPaste)append(char);else result.push(char);
  }
  // Delay source flow until readline and paste listeners have been installed.
  let started=false;
  result.start=()=>{if(!started){started=true;source.pipe(result);}return result;};
  return result;
}

export function createInteractiveTurnReader(readlineInterface, {maxBytes=MAX_INTERACTIVE_TURN_BYTES,rawInputStream=null}={}) {
  if (!readlineInterface || typeof readlineInterface.on !== 'function') throw new TypeError('READLINE_INTERFACE_REQUIRED');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('INTERACTIVE_TURN_LIMIT_INVALID');
  const waiting = [];
  const queued = [];
  let active = null;
  let parts = [];
  let size = 0;
  let closed = false;
  let skipPostRawPasteEmptyLine = false;
  const count = s => Buffer.byteLength(s, 'utf8');
  function deliver(item) {
    if (waiting.length) waiting.shift()(item);
    else if (queued.length < 256) queued.push(item);
    else { queued.length = 0; queued.push({error:'INTERACTIVE_QUEUE_OVERFLOW'}); }
  }
  function append(text) {
    const extra = count(text) + (parts.length ? 1 : 0);
    if (size + extra > maxBytes) {
      active='discard';
      parts=[];
      size=0;
      deliver({error:'INTERACTIVE_TURN_TOO_LARGE'});
      return;
    }
    parts.push(text);
    size+=extra;
  }
  function finish() {
    const text=parts.join('\n');
    parts=[];size=0;active=null;
    if (text.trim()) deliver({text,framed:true});
    else deliver({error:'INTERACTIVE_TURN_EMPTY'});
  }
  function receive(line) {
    if (closed) return;
    if (skipPostRawPasteEmptyLine) {
      skipPostRawPasteEmptyLine=false;
      if (line==='') return;
    }
    if (active===null && line==='') return;
    // TTY escape sequences are control framing, not user instructions.
    if (active === 'discard') {
      if (line === '/end' || line === '>>>' || line.includes('\x1b[201~')) active=null;
      return;
    }
    if (active === 'explicit') {
      if (line === '/end' || line === '>>>') {finish();return;}
      append(line === '//end' ? '/end' : line === '\\>>>' ? '>>>' : line);
      return;
    }
    if (active === 'bracketed') {
      const end=line.indexOf('\x1b[201~');
      if (end === -1) {append(line);return;}
      const tail=line.slice(end+6);
      if (tail) {active=null;parts=[];size=0;deliver({error:'BRACKETED_PASTE_TRAILING_TEXT'});return;}
      if (end > 0 || parts.length===0) append(line.slice(0,end));
      if (active === 'bracketed') finish();
      return;
    }
    if (line === '/paste' || line === '<<<') {active='explicit';parts=[];size=0;return;}
    const start=line.indexOf('\x1b[200~');
    if (start!==-1) {
      if (start!==0) {deliver({error:'BRACKETED_PASTE_PREFIX_INVALID'});return;}
      const after=line.slice(6);
      active='bracketed';parts=[];size=0;
      receive(after);
      return;
    }
    if (line.includes('\x1b[201~')) {deliver({error:'BRACKETED_PASTE_UNPAIRED_END'});return;}
    if (count(line)>maxBytes) deliver({error:'INTERACTIVE_TURN_TOO_LARGE'});
    else deliver({text:line,framed:false});
  }
  if(rawInputStream){
    if(typeof rawInputStream.on!=='function')throw new TypeError('INTERACTIVE_RAW_INPUT_INVALID');
    rawInputStream.on('paste',text=>{
      skipPostRawPasteEmptyLine=true;
      if(active==='explicit'){
        for(const line of text.split('\n')){if(active==='explicit')append(line);}
      }else if(active){deliver({error:'INTERACTIVE_PASTE_MODE_CONFLICT'});}
      else if(!text.trim())deliver({error:'INTERACTIVE_TURN_EMPTY'});
      else if(count(text)>maxBytes)deliver({error:'INTERACTIVE_TURN_TOO_LARGE'});
      else deliver({text,framed:true});
    });
    rawInputStream.on('paste-error',error=>{
      if(active) {active='discard';parts=[];size=0;}
      deliver({error});
    });
  }
  readlineInterface.on('line',receive);
  readlineInterface.on('close',()=>{
    if (active) {active=null;parts=[];size=0;deliver({error:'INTERACTIVE_PASTE_INCOMPLETE'});}
    closed=true;
    while(waiting.length)waiting.shift()(null);
  });
  if(typeof rawInputStream?.start==='function')rawInputStream.start();
  return Object.freeze({
    nextTurn:()=>queued.length?Promise.resolve(queued.shift()):closed?Promise.resolve(null):new Promise(resolve=>waiting.push(resolve)),
    get pendingCount(){return queued.length;},
    get mode(){return active??'single-line';},
  });
}
