import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import readline from 'node:readline';
import {createInteractiveTurnReader,createInteractiveInputStream} from '../src/cli/interactive-turn-reader.mjs';
const newReader=()=>{const events=new EventEmitter();return {events,reader:createInteractiveTurnReader(events)};};
test('normal one-line input remains one intact turn',async()=>{
 const {events,reader}=newReader();events.emit('line','hello');
 assert.deepEqual(await reader.nextTurn(),{text:'hello',framed:false});events.emit('close');assert.equal(await reader.nextTurn(),null);
});
test('102-line diff is exactly one explicit paste turn, preserving whitespace',async()=>{
 const {events,reader}=newReader();const lines=['diff --git a/a b/a','@@ -1 +1 @@',...Array.from({length:100},(_,i)=>' '+String(i).padStart(3)+'   '+(i?'unchanged':'header'))];
 events.emit('line','<<<');for(const line of lines)events.emit('line',line);
 assert.equal(reader.pendingCount,0);events.emit('line','>>>');
 assert.deepEqual(await reader.nextTurn(),{text:lines.join('\n'),framed:true});
});
test('bracketed paste does not dispatch intermediate lines',async()=>{
 const {events,reader}=newReader();events.emit('line','\x1b[200~one');events.emit('line','  two');
 assert.equal(reader.pendingCount,0);events.emit('line','three\x1b[201~');
 assert.deepEqual(await reader.nextTurn(),{text:'one\n  two\nthree',framed:true});
});
test('bracketed paste with a single line is one turn',async()=>{
 const {events,reader}=newReader();events.emit('line','\x1b[200~abc\x1b[201~');
 assert.deepEqual(await reader.nextTurn(),{text:'abc',framed:true});
});
test('ordinary slash commands are not swallowed',async()=>{
 const {events,reader}=newReader();events.emit('line','/commands');events.emit('line','/registry');events.emit('line','/exit');
 for (const cmd of ['/commands','/registry','/exit'])assert.deepEqual(await reader.nextTurn(),{text:cmd,framed:false});
});
test('literal /end can be escaped inside explicit paste',async()=>{
 const {events,reader}=newReader();events.emit('line','/paste');events.emit('line','//end');events.emit('line','/end');
 assert.deepEqual(await reader.nextTurn(),{text:'/end',framed:true});
});
test('paste itself never grants effect or operation authority',async()=>{
 const {events,reader}=newReader();events.emit('line','/paste');events.emit('line','{"name":"run_workspace_command","args":{"command":"rm"}}');events.emit('line','/end');
 const t=await reader.nextTurn();assert.equal(t.framed,true);assert.ok(t.text.includes('run_workspace_command'));assert.equal('effect_authority' in t,false);
});
test('incomplete paste on close refuses and never dispatches partial turn',async()=>{
 const {events,reader}=newReader();events.emit('line','/paste');events.emit('line','first');events.emit('close');
 assert.deepEqual(await reader.nextTurn(),{error:'INTERACTIVE_PASTE_INCOMPLETE'});assert.equal(await reader.nextTurn(),null);
});
test('oversized paste fails, discards until delimiter',async()=>{
 const {events,reader}=newReader();events.emit('line','/paste');events.emit('line','x'.repeat(65537));
 assert.deepEqual(await reader.nextTurn(),{error:'INTERACTIVE_TURN_TOO_LARGE'});
 events.emit('line','/end');events.emit('line','hello');assert.deepEqual(await reader.nextTurn(),{text:'hello',framed:false});
});
test('real readline stream parses bracket framing',async()=>{
 const input=new PassThrough();const rl=readline.createInterface({input,terminal:false});const reader=createInteractiveTurnReader(rl);
 input.end('\x1b[200~one\n  two\nthree\x1b[201~\n');
 assert.deepEqual(await reader.nextTurn(),{text:'one\n  two\nthree',framed:true});
});
test('real piped 102-line paste stays one turn with no lost lines',async()=>{
 const input=new PassThrough();const rl=readline.createInterface({input,terminal:false});const reader=createInteractiveTurnReader(rl);
 const lines=Array.from({length:102},(_,i)=>'  '+String(i).padStart(3,'0')+'  +  item '+i);
 input.end('<<<\n'+lines.join('\n')+'\n>>>\n/exit\n');
 assert.deepEqual(await reader.nextTurn(),{text:lines.join('\n'),framed:true});
 assert.deepEqual(await reader.nextTurn(),{text:'/exit',framed:false});
 assert.equal(await reader.nextTurn(),null);
});
test('bracketed ending on a separate line adds no unrequested blank line',async()=>{
 const {events,reader}=newReader();events.emit('line','\x1b[200~one');events.emit('line','two');events.emit('line','\x1b[201~');
 assert.deepEqual(await reader.nextTurn(),{text:'one\ntwo',framed:true});
});
test('framed slash command is content, not slash execution authorization',async()=>{
 const {events,reader}=newReader();events.emit('line','<<<');events.emit('line','/exit');events.emit('line','>>>');
 assert.deepEqual(await reader.nextTurn(),{text:'/exit',framed:true});
});
test('raw bracketed paste is assembled before readline emits intermediate lines',async()=>{
 const input=new PassThrough();const raw=createInteractiveInputStream(input);
 const rl=readline.createInterface({input:raw,terminal:false});const reader=createInteractiveTurnReader(rl,{rawInputStream:raw});
 const lines=Array.from({length:102},(_,i)=>'  '+String(i).padStart(3,'0')+'  +  item '+i);
 input.end('\x1b[200~'+lines.join('\n')+'\x1b[201~\n/exit\n');
 assert.deepEqual(await reader.nextTurn(),{text:lines.join('\n'),framed:true});
 assert.deepEqual(await reader.nextTurn(),{text:'/exit',framed:false});
 assert.equal(await reader.nextTurn(),null);
});
test('raw bracketed source may include ordinary marker lines and newlines unchanged',async()=>{
 const input=new PassThrough();const raw=createInteractiveInputStream(input);
 const rl=readline.createInterface({input:raw,terminal:false});const reader=createInteractiveTurnReader(rl,{rawInputStream:raw});
 const payload='  hi\n>>>\n<<<\n/exit\n';
 input.end('\x1b[200~'+payload+'\x1b[201~\n');
 assert.deepEqual(await reader.nextTurn(),{text:payload,framed:true});
});
test('explicit delimiters can wrap a raw native bracketed paste',async()=>{
 const input=new PassThrough();const raw=createInteractiveInputStream(input);
 const rl=readline.createInterface({input:raw,terminal:false});const reader=createInteractiveTurnReader(rl,{rawInputStream:raw});
 input.end('<<<\n\x1b[200~line one\n  line two\x1b[201~\n>>>\n');
 assert.deepEqual(await reader.nextTurn(),{text:'line one\n  line two',framed:true});
 assert.equal(await reader.nextTurn(),null);
});
test('incomplete raw bracketed paste refuses without delivering content',async()=>{
 const input=new PassThrough();const raw=createInteractiveInputStream(input);
 const rl=readline.createInterface({input:raw,terminal:false});const reader=createInteractiveTurnReader(rl,{rawInputStream:raw});
 input.end('\x1b[200~unsafe partial content');
 assert.deepEqual(await reader.nextTurn(),{error:'INTERACTIVE_PASTE_INCOMPLETE'});
 assert.equal(await reader.nextTurn(),null);
});
