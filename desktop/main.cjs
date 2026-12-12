const {app,BrowserWindow,ipcMain,Menu,dialog,shell} = require('electron')
require('./browser-security.cjs').assertBrowserSafety()
app.enableSandbox()
const path=require('node:path')
const fs=require('node:fs')
const {pathToFileURL}=require('node:url')
const {webUrl}=require('./url.cjs')

let win,server=''
let settings={}
const connectPage=pathToFileURL(path.join(__dirname,'connect.html')).href
const configPath=()=>path.join(app.getPath('userData'),'connection.json')
function save(){fs.writeFileSync(configPath(),JSON.stringify({server:settings.server||''}),{mode:0o600})}
async function connect(input){
  const url=webUrl(input)
  const parsed=new URL(url)
  if(parsed.pathname!=='/'||parsed.search||parsed.hash)throw Error('서버의 기본 주소를 입력해 주세요. 예: http://localhost:3002')
  server=url
  settings.server=server;save()
  try{await win.loadURL(server)}catch{await win.loadFile(path.join(__dirname,'connect.html'));throw Error('서버에 연결하지 못했습니다. 주소와 서버 실행 상태를 확인해 주세요.')}
}
// Only the connection page asks anything of the app: the saved address, and a new one.
ipcMain.handle('desktop-app',async(event,data)=>{
  if(!data||typeof data.action!=='string')throw Error('잘못된 요청')
  if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==connectPage)throw Error('허용되지 않는 요청')
  if(data.action==='settings')return {server:settings.server||''}
  if(data.action==='connect')return connect(data.url)
  throw Error('허용되지 않는 요청')
})
app.whenReady().then(async()=>{
  try{settings=JSON.parse(fs.readFileSync(configPath(),'utf8'))}catch{}
  win=new BrowserWindow({width:1440,height:960,minWidth:900,minHeight:600,backgroundColor:'#1b1c20',webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,partition:'persist:agentboard-app'}})
  win.webContents.on('will-navigate',(e,url)=>{if(!server||new URL(url).origin!==new URL(server).origin)e.preventDefault()})
  win.webContents.on('will-redirect',(e,url)=>{if(!server||new URL(url).origin!==new URL(server).origin)e.preventDefault()})
  // A link the page opens goes to the computer's own browser.
  win.webContents.setWindowOpenHandler(({url})=>{try{void shell.openExternal(webUrl(url))}catch{}return {action:'deny'}})
  // The app's own page may record audio (voice input, transcribed on the server);
  // nothing else is granted.
  win.webContents.session.setPermissionRequestHandler((wc,permission,callback,details)=>{
    let own=false
    try{own=!!server&&wc===win.webContents&&new URL(details.requestingUrl).origin===new URL(server).origin}catch{}
    const types=details.mediaTypes||[]
    callback(own&&permission==='media'&&types.length>0&&types.every(type=>type==='audio'))
  })
  win.webContents.on('will-prevent-unload',event=>{
    const response=dialog.showMessageBoxSync(win,{type:'question',message:'저장하지 않은 파일 변경이 있습니다.',detail:'변경을 버리고 이 화면을 닫을까요?',buttons:['취소','닫기'],defaultId:0,cancelId:0})
    if(response===1)event.preventDefault()
  })
  win.on('closed',()=>app.quit())
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform==='darwin'?[{role:'appMenu'}]:[]),
    {label:'AgentBoard',submenu:[
      {label:'서버 연결 변경',click:async()=>{
        const {response}=await dialog.showMessageBox(win,{type:'question',message:'서버 연결을 변경할까요?',buttons:['취소','변경'],defaultId:0,cancelId:0})
        if(response!==1)return
        server='';void win.loadFile(path.join(__dirname,'connect.html'))
      }},{type:'separator'},{role:'quit'}]},
    {role:'editMenu'},{label:'보기',submenu:[{role:'reload'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},{role:'togglefullscreen'}]},
  ]))
  const arg=process.argv.find(v=>v.startsWith('--server='))?.slice(9)
  const target=arg||process.env.AGENTBOARD_SERVER_URL||settings.server
  if(target){try{await connect(target)}catch{await win.loadFile(path.join(__dirname,'connect.html'))}}
  else await win.loadFile(path.join(__dirname,'connect.html'))
})
app.on('window-all-closed',()=>app.quit())
