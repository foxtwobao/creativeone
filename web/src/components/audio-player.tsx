import { useRef, useState } from "react";
import { Button } from "antd";
import { Play } from "lucide-react";

export function AudioPlayer({ url }: { url: string }) {
    const player=useRef<HTMLAudioElement>(null);
    const [speed,setSpeed]=useState(1);
    const [active, setActive] = useState(false);
    const [error, setError] = useState(false);
    return <div className="space-y-2">
        {active ? <audio ref={player} onRateChange={event=>setSpeed(event.currentTarget.playbackRate)} src={url} controls autoPlay preload="none" className="h-10 w-full" onError={() => setError(true)} /> : <Button type="text" icon={<Play size={15} />} onClick={() => setActive(true)}>试听音频</Button>}
        {active && !error && <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">试听速度
            <select value={speed} className="rounded-md bg-muted px-2 py-1 text-foreground" onChange={event=>{
                if(player.current)player.current.playbackRate=Number(event.target.value);
            }}>
                {[...new Set([0.75,1,1.25,1.5,2,speed])].map(rate=><option value={rate} key={rate}>{rate}×</option>)}
            </select>不改变原文件</label>}
        {error ? <p role="status" className="!mb-0 text-xs text-muted-foreground">浏览器无法播放此音频，可下载原文件使用支持其编码的播放器打开。</p> : null}
    </div>;
}
