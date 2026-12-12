import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {onAuthStateChanged} from 'firebase/auth';
import {auth} from '../../src/firebase/config';
import AISettings from '../../src/features/AISettings/AISettings.jsx';
import '../../src/index.css';
// Explicit fixture capability on dedicated localhost emulator only. Does
// not enable Railway/AI/consent traffic or change application feature flags.
if(import.meta.env.VITE_USE_FIREBASE_EMULATORS!=='true'||location.hostname!=='127.0.0.1')throw Error('unsafe-fixture');
function Fixture(){
 const [uid,setUid]=useState(null),[theme,setTheme]=useState('dark');
 const [available,setAvailable]=useState(true);
 useEffect(()=>onAuthStateChanged(auth,user=>setUid(user?.uid||null)),[]);
 return <main className="reflect-app" data-theme={theme} style={{width:'100%',minHeight:'100vh'}}>
  <button onClick={()=>setTheme(x=>x==='dark'?'light':'dark')}>Тема</button>
  <button onClick={()=>setAvailable(x=>!x)}>Доступность Auto</button>
  {uid&&<AISettings key={uid} userId={uid} autoAvailable={available}/>}
 </main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
