using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

// External, bounded, read-only observer sampler. No injected code or game function calls.
public sealed class RiftCastObserverReader : IDisposable {
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] buffer, UIntPtr size, out UIntPtr read);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    // Each layout is selected by the complete on-disk executable SHA-256.
    // Keep previous builds explicit so a patch never reuses another build's offsets.
    sealed class Layout {
        public string Profile = "cn-16.20.824.8524";
        public Func<uint,float> DecodeExpiry;
        public int BuffDuration, BuffStacks = 0x38, BuffName = 8;
        public int SpellReadyAt = 0x30, SpellDuration = 0x74;
        public int GameTime = 0x1efa788;
        public int Heroes = 0x1ee9370;
        public int Minions = 0x1ee93b0;
        public int Scores = 0x1ee9418;
        public int Objectives = 0x1ee9298;
        public int Turrets = 0x1ef3218;
        public int Champion = 0x41d0;
        public int Team = 0x239;
        public int NetworkId = 0xbc;
        public int Health = 0x1060;
        public int MaxHealth = 0x1088;
        public int Resource = 0x340;
        public int MaxResource = 0x368;
        public int Level = 0x4be0;
        public int Experience = 0x4bb8;
        public int CurrentGold = 0x2848;
        public int TotalGold = 0x2870;
        public int Vision = 0x53a8;
        public int Spells = 0x3be0;
        public int BuffStart = 0x2e68;
        public int BuffEnd = 0x2e70;
        public int Runes = 0x4f28;
        public int PositionX = 0x1e0;
        public int PositionZ = 0x1e8;
    }
    static Layout SelectLayout(string hash) {
        if(hash=="EE3C887B4579AEAB12CA77B2A43CC1CC3411A8AA30BC43D2DFEA856F6CE497C8")return new Layout();
        bool patch848=hash=="D41F64380883456E42D6245F417BFA9B36EB5DFDC256F65FAE85C9A9F3A33AB5" ||
                      hash=="970D2B6BCE9E10B697877500B15BD86A2ABEB1BC7156B0EEC07D77E752BFCD78";
        if(patch848||hash=="D47821F560DC6C217695A62CC542C79FE9E54DE44634C0264DF2302AAAAFB0B8")return new Layout {
            Profile=patch848?"cn-16.24.848.5056":"cn-16.24.847.6386", DecodeExpiry=DecodeBuffExpiry1624, BuffStacks=0x38, BuffName=0x60,
            SpellReadyAt=0x38, SpellDuration=0x7c,
            GameTime=0x1cc03c8, Heroes=0x1cb6130, Minions=0x1cb6170,
            Scores=0x1cb61e0, Objectives=0x1cb6058, Turrets=0x1cc0108,
            Champion=0x38b8, Team=0x154, NetworkId=0x78,
            Health=0x928, MaxHealth=0x950, Resource=0x238, MaxResource=0x260,
            Level=0x40a8, Experience=0x4080, CurrentGold=0x2058, TotalGold=0x2080,
            Vision=0x4850, Spells=0x33b0, BuffStart=0x2620, BuffEnd=0x2628,
            Runes=0x43e0, PositionX=0xf0, PositionZ=0xf8,
        };
        if(hash=="D98CCE8AD7863925C3B85D19A2F7C573506B08A738B5547A37697838E6060A5E")return new Layout {
            Profile="cn-16.23.840.6595", BuffDuration=0x20, BuffStacks=0x38, BuffName=0x60,
            SpellReadyAt=0x3c, SpellDuration=0x80,
            GameTime=0x1cde670, Heroes=0x1cd0b70, Minions=0x1cd0bb0,
            Scores=0x1cd0c18, Objectives=0x1cd0a98, Turrets=0x1cda808,
            Champion=0x3898, Team=0x164, NetworkId=0x80,
            Health=0x938, MaxHealth=0x960, Resource=0x248, MaxResource=0x270,
            Level=0x4068, Experience=0x4040, CurrentGold=0x2038, TotalGold=0x2060,
            Vision=0x4810, Spells=0x3390, BuffStart=0x2600, BuffEnd=0x2608,
            Runes=0x43a0, PositionX=0x100, PositionZ=0x108,
        };
        if(hash=="0A3DB62E27BB20E88B9FA1111EDC5BD9F80F6D1969B70D7FA3739B9CE3C0691D")return new Layout {
            Profile="cn-16.22.836.1077", BuffDuration=0x24, BuffStacks=0x40, BuffName=0x60,
            SpellReadyAt=0x38, SpellDuration=0x7c,
            GameTime=0x1cc9e78, Heroes=0x1cbc590, Minions=0x1cbc5d0,
            Scores=0x1cbc638, Objectives=0x1cbc4b8, Turrets=0x1cc61d8,
            Champion=0x3878, Team=0x15c, NetworkId=0x80,
            Health=0x930, MaxHealth=0x958, Resource=0x240, MaxResource=0x268,
            Level=0x4048, Experience=0x4020, CurrentGold=0x2030, TotalGold=0x2058,
            Vision=0x47f8, Spells=0x3380, BuffStart=0x25f8, BuffEnd=0x2600,
            Runes=0x4388, PositionX=0xf8, PositionZ=0x100,
        };
        if(hash=="6CA9446AC4E65A311CB0796B72A459097CDF912A337619D1D1FD207E01AEDD6F" || hash=="8DD49307106F45F65288425CE5291B9DE4D0AD50E721D9255C0F63B888BAF0EE") {
            bool patch832=hash=="8DD49307106F45F65288425CE5291B9DE4D0AD50E721D9255C0F63B888BAF0EE";
            return new Layout {
            Profile=patch832?"cn-16.21.832.5350":"cn-16.21.829.9102", DecodeExpiry=DecodeBuffExpiry, SpellReadyAt=0x38, SpellDuration=0x80,
            GameTime=patch832?0x1c87618:0x1c88618,
            Heroes=patch832?0x1c7afb0:0x1c7bfb0,
            Minions=patch832?0x1c7aff0:0x1c7bff0,
            Scores=patch832?0x1c7b058:0x1c7c058,
            Objectives=patch832?0x1c7aed8:0x1c7bed8,
            Turrets=patch832?0x1c83ac8:0x1c84ac8,
            Champion=0x3890,
            Team=0x158,
            NetworkId=0x78,
            Health=0x930,
            MaxHealth=0x958,
            Resource=0x238,
            MaxResource=0x260,
            Level=0x4048,
            Experience=0x4020,
            CurrentGold=0x2030,
            TotalGold=0x2058,
            Vision=0x47f0,
            Spells=0x3388,
            BuffStart=0x2600,
            BuffEnd=0x2608,
            Runes=0x4380,
            PositionX=0xf0,
            PositionZ=0xf8,
            };
        }
        return null;
    }
    Layout layout;
    static uint RotateLeft(uint value,int count) {return (value<<count)|(value>>(32-count));}
    float BuffExpiry(long buff) {
        if(layout.BuffDuration!=0) {
            float from=Range(buff+0x18,0,200000), duration=Range(buff+layout.BuffDuration,0,1000000);
            return from+duration;
        }
        if(layout.DecodeExpiry==null)return Float(buff+0x1c);
        return layout.DecodeExpiry(BitConverter.ToUInt32(Read(buff+0x1c,4),0));
    }
    static float DecodeBuffExpiry1624(uint bits) {
        // A seek shortens +0x20 to the duration left at the keyframe, but +0x18 still
        // holds the original start. Use the absolute end from +0x1c (RVA 0x709010).
        const uint mask=0x72995e27;
        unchecked {bits=RotateLeft(RotateLeft(bits+mask,1)^mask,12)^mask;}
        return FiniteBuffExpiry(bits);
    }
    static float DecodeBuffExpiry(uint bits) {
        // Inverse of the 16.21 BuffInstance expiry setter at RVA 0x732bd8.
        // Decode the copied four bytes locally; the observer process remains read-only.
        unchecked {bits=RotateLeft(bits^0x496e69c7,4)^0x496e69c7;bits=RotateLeft(bits-0x7fefb89b,18)-0x0b5af6f5;}
        return FiniteBuffExpiry(bits);
    }
    static float FiniteBuffExpiry(uint bits) {
        float value=BitConverter.ToSingle(BitConverter.GetBytes(bits),0);
        // Permanent cosmetic/system buffs use very distant finite expiry times.
        if(float.IsNaN(value)||float.IsInfinity(value))throw new InvalidDataException("buff-expiry");
        return value;
    }
    IntPtr handle; long imageBase; int attachedPid; DateTime attachedStart;
    public void Dispose() { if(handle != IntPtr.Zero) CloseHandle(handle); handle=IntPtr.Zero; attachedPid=0; }
    static Dictionary<string,object> Obj(params object[] pairs) { var d=new Dictionary<string,object>(); for(int i=0;i<pairs.Length;i+=2)d[(string)pairs[i]]=pairs[i+1];return d; }
    byte[] Read(long address, int size) {
        if(address<65536 || address>0x7fffffff0000 || size<0 || size>65536)throw new InvalidDataException("invalid-address");
        byte[] bytes=new byte[size]; UIntPtr read;
        if(!ReadProcessMemory(handle,new IntPtr(address),bytes,(UIntPtr)size,out read)||read.ToUInt64()!=(ulong)size)throw new IOException("read-failed");
        return bytes;
    }
    long Ptr(long a) { return BitConverter.ToInt64(Read(a,8),0); }
    int Int(long a) { return BitConverter.ToInt32(Read(a,4),0); }
    float Float(long a) { float f=BitConverter.ToSingle(Read(a,4),0);if(float.IsNaN(f)||float.IsInfinity(f))throw new InvalidDataException("invalid-number");return f; }
    float Range(long a,float min,float max) {float f=Float(a);if(f<min||f>max)throw new InvalidDataException("out-of-range");return f;}
    string String(long a) {
        var bytes=Read(a,32);long n=BitConverter.ToInt64(bytes,16),cap=BitConverter.ToInt64(bytes,24);
        if(n<1||n>80||cap<n||cap>4096)throw new InvalidDataException("invalid-string");
        return Encoding.ASCII.GetString(cap>15?Read(BitConverter.ToInt64(bytes,0),(int)n):bytes,0,(int)n);
    }
    string CString(long a) {var bytes=Read(a,128);int n=Array.IndexOf(bytes,(byte)0);if(n<1||n>100)return "";return Encoding.ASCII.GetString(bytes,0,n);}
    Dictionary<string,object> Spell(long hero,int index,float time) {
        long slot=Ptr(hero+layout.Spells+index*8);if(slot==0)return Obj("state","unknown");
        int level=Int(slot+0x28);float end=Range(slot+layout.SpellReadyAt,-1,200000),duration=Float(slot+layout.SpellDuration);
        if(level<0||level>6)return Obj("state","unknown");
        // Form changes can retain a negative historical duration after expiry.
        if(duration>10000||duration<0&&end>time)return Obj("state","unknown");
        return Obj("level",level,"readyAt",Math.Max(0,end),"totalCooldown",Math.Max(0,duration),
          "state",index<4&&level==0?"unlearned":index>=6&&level==0?"unknown":end>time?"cooldown":"ready");
    }
    // Same page used by Live Client fullRunes. Six choices followed by three stat shards.
    Dictionary<string,object> Runes(long hero) {
        long page=hero+layout.Runes,begin=Ptr(page+0x230),end=Ptr(page+0x238);
        if(begin<65536||end-begin!=9*0x50)throw new InvalidDataException("rune-page");
        int primary=Int(Ptr(page+0x198)),secondary=Int(Ptr(page+0x1e8));
        if(primary==secondary||primary<8000||primary>8400||primary%100!=0||secondary<8000||secondary>8400||secondary%100!=0)throw new InvalidDataException("rune-trees");
        var general=new List<object>();var stats=new List<object>();var unique=new HashSet<int>();
        for(int i=0;i<9;i++) {
            int id=Int(Ptr(begin+i*0x50)+8);
            if(i<6){if(id<8000||id>10000||!unique.Add(id))throw new InvalidDataException("rune-id");general.Add(Obj("id",id));}
            else {if(id<5001||id>5013)throw new InvalidDataException("rune-shard");stats.Add(Obj("id",id));}
        }
        return Obj("generalRunes",general,"statRunes",stats,"primaryRuneTree",Obj("id",primary),"secondaryRuneTree",Obj("id",secondary));
    }
    Dictionary<string,object> Buffs(long hero,float time) {
        long start=Ptr(hero+layout.BuffStart),end=Ptr(hero+layout.BuffEnd);long count=(end-start)/16;
        if(start<65536||end<start||(end-start)%16!=0||count>256)throw new InvalidDataException("buff-list");
        var result=Obj("baron",false,"elder",false);
        for(int i=0;i<count;i++) {
            long buff=Ptr(start+i*16);if(buff==0)continue;
            if(Int(buff+layout.BuffStacks)<=0)continue;
            float from=Float(buff+0x18),until=BuffExpiry(buff);
            if(from>time||until<=time)continue;
            string name=CString(Ptr(Ptr(buff+0x10)+layout.BuffName)).ToLowerInvariant();
            if(name=="exaltedwithbaronnashor") {result["baron"]=true;result["baronExpiresAt"]=until;}
            if(name=="aspectofthedragon") {result["elder"]=true;result["elderExpiresAt"]=until;}
        }
        return result;
    }
    IEnumerable<Dictionary<string,object>> ActiveBuffs(long obj,float time) {
        long start=Ptr(obj+layout.BuffStart),end=Ptr(obj+layout.BuffEnd);
        if(start<65536||end<start||(end-start)%16!=0||(end-start)/16>256)yield break;
        for(long entry=start;entry<end;entry+=16) {
            long buff=Ptr(entry);if(buff==0)continue;
            if(Int(buff+layout.BuffStacks)<=0)continue;
            float from=Float(buff+0x18),until=BuffExpiry(buff);
            if(from>time||until<=time)continue;
            yield return Obj("name",CString(Ptr(Ptr(buff+0x10)+layout.BuffName)).ToLowerInvariant(),"until",until);
        }
    }
    static string DragonElement(string name) {
        if(name.Contains("infernal")||name.Contains("fire"))return "fire";
        if(name.Contains("ocean")||name.Contains("water"))return "water";
        if(name.Contains("mountain")||name.Contains("earth"))return "earth";
        if(name.Contains("cloud")||name.Contains("air"))return "air";
        if(name.Contains("hextech"))return "hextech";
        if(name.Contains("chemtech"))return "chemtech";
        return null;
    }
    // Same statistics tree used by Live Client scores; retain exact CS before its /10 truncation.
    Dictionary<uint,Dictionary<string,object>> Scores() {
        long head=Ptr(Ptr(imageBase+layout.Scores)+0x30);
        var pending=new Stack<long>();pending.Push(Ptr(head+8));
        var seen=new HashSet<long>();var result=new Dictionary<uint,Dictionary<string,object>>();
        while(pending.Count>0) {
            long node=pending.Pop();if(node==head||node==0||!seen.Add(node))continue;
            if(seen.Count>32)throw new InvalidDataException("stats-tree");
            if(Read(node+0x19,1)[0]!=0)continue;
            pending.Push(Ptr(node));pending.Push(Ptr(node+0x10));
            long begin=Ptr(node+0x28),end=Ptr(node+0x30);
            if(end-begin!=8)continue;
            long stats=Ptr(begin);int kills=Int(stats+0x310),deaths=Int(stats+0x338),assists=Int(stats+0x360);
            if(kills<0||kills>1000||deaths<0||deaths>1000||assists<0||assists>1000)continue;
            int cs=(int)Math.Floor(Range(stats+0x270,0,10000)+0.00001f)+(int)Math.Floor(Range(stats+0x298,0,10000)+0.00001f);
            result[unchecked((uint)Int(node+0x20))]=Obj("kills",kills,"deaths",deaths,"assists",assists,"creepScore",cs);
        }
        return result;
    }
    // Native replay scoreboard uses this per-team objective manager, independent of event history.
    object ObjectiveCounts() {
        long manager=Ptr(imageBase+layout.Objectives),turrets=Ptr(imageBase+layout.Turrets);
        var result=Obj();
        for(int side=0;side<2;side++) {
            long row=manager+(side==0?0x18:0x68);
            var counts=Obj("towers",Int(turrets+(side==0?0x14:8)),
                "dragons",Int(row+3*8),"heralds",Int(row+4*8),"elders",Int(row+5*8),
                "barons",Int(row+6*8),"voidgrubs",Int(row+7*8));
            foreach(var value in counts)if((int)value.Value<0||(int)value.Value>(value.Key=="towers"?11:100))throw new InvalidDataException("objective-count");
            result[side==0?"blue":"red"]=counts;
        }
        return result;
    }
    object NeutralUnits() {
        var result=new List<object>();long manager=Ptr(imageBase+layout.Minions),list=Ptr(manager+8);int count=Int(manager+16);
        if(count<1||count>2048)throw new InvalidDataException("neutral-list");
        for(int i=0;i<count;i++)try {
            long unit=Ptr(list+i*8);string name=String(unit+layout.Champion).ToLowerInvariant();
            string kind=name=="sru_baron"?"barons":name=="sru_riftherald"?"heralds":name=="sru_horde"?"voidgrubs":name.StartsWith("sru_dragon")?(name.Contains("elder")?"elders":"dragons"):null;
            if(kind!=null)result.Add(Obj("id",BitConverter.ToUInt32(Read(unit+layout.NetworkId,4),0),"kind",kind));
        }catch { }
        return result;
    }
    object NeutralObjectives(long heroes,float time) {
        bool elder=false;string element=null;
        for(int i=0;i<10;i++)try {foreach(var buff in ActiveBuffs(Ptr(heroes+i*8),time)) {
            string name=(string)buff["name"];
            if(name.StartsWith("srx_dragonsoulbuff")) {
                if(name.EndsWith("_preview"))element=DragonElement(name);
                else elder=true;
            }
            if(name=="aspectofthedragon")elder=true;
        }} catch { }
        long manager=Ptr(imageBase+layout.Minions),list=Ptr(manager+8);int count=Int(manager+16);
        if(count<1||count>2048)throw new InvalidDataException("neutral-list");
        Dictionary<string,object> top=null,bottom=null;float topDue=0,bottomDue=0;
        for(int i=0;i<count;i++)try {
            long obj=Ptr(list+i*8);string name=String(obj+layout.Champion).ToLowerInvariant();
            if(!name.StartsWith("sru_"))continue;
            float hp=Range(obj+layout.Health,0,200000);if(hp<=0)continue;
            if(name=="sru_baron")top=Obj("kind","baron","state","alive");
            else if(name=="sru_riftherald")top=Obj("kind","herald","state","alive");
            else if(name=="sru_horde")top=Obj("kind","grubs","state","alive");
            else if(name.StartsWith("sru_dragon")) {
                bottom=Obj("kind",name.Contains("elder")?"elder":"dragon","state","alive");
                var current=DragonElement(name);if(current!=null)bottom["element"]=current;
            } else if(name=="sru_camprespawnmarker") {
                float x=Float(obj+layout.PositionX),z=Float(obj+layout.PositionZ);
                bool upper=Math.Abs(x-5007)<500&&Math.Abs(z-10471)<500;
                bool lower=Math.Abs(x-9866)<500&&Math.Abs(z-4414)<500;
                if(!upper&&!lower)continue;
                foreach(var buff in ActiveBuffs(obj,time)) {
                    string kind=(string)buff["name"];float due=(float)buff["until"];
                    if(kind=="camprespawncountdownhidden")due+=60;
                    else if(kind!="camprespawncountdownvisible")continue;
                    if(due<=time||due>time+900)continue;
                    if(upper)topDue=due;else bottomDue=due;
                }
            }
        } catch { }
        if(top==null) {
            string kind=time<480?"grubs":time<900?"herald":"baron";
            float due=topDue>time?topDue:time<480?480:time<900?900:time<1200?1200:0;
            top=Obj("kind",kind,"state",due>time?"countdown":"unknown");if(due>time)top["dueAt"]=due;
        }
        if(bottom==null) {
            float due=bottomDue>time?bottomDue:time<300?300:0;
            bottom=Obj("kind",elder?"elder":"dragon","state",due>time?"countdown":"unknown");
            if(due>time)bottom["dueAt"]=due;if(!elder&&element!=null)bottom["element"]=element;
        }
        return new object[]{top,bottom};
    }
    public object Sample() {return Sample(0,0);}
    public object Sample(int expectedPid,long expectedStart) {
        try {
            var processes=Process.GetProcessesByName("League of Legends");
            if(processes.Length!=1) {foreach(var p in processes)p.Dispose();Dispose();return Obj("ok",false,"reason",processes.Length==0?"game-not-running":"ambiguous-process");}
            using(var process=processes[0]) {
                if(expectedPid!=0&&(process.Id!=expectedPid||process.StartTime.ToUniversalTime().Ticks!=expectedStart)){
                    Dispose();return Obj("ok",false,"reason","spectator-unconfirmed");
                }
                if(handle==IntPtr.Zero||attachedPid!=process.Id||attachedStart!=process.StartTime) {
                    Dispose();var module=process.MainModule;
                    string hash;using(var sha=SHA256.Create())using(var file=File.OpenRead(module.FileName))hash=BitConverter.ToString(sha.ComputeHash(file)).Replace("-","");
                    layout=SelectLayout(hash);
                    if(layout==null)return Obj("ok",false,"reason","unsupported-build","version",module.FileVersionInfo.FileVersion);
                    handle=OpenProcess(0x1010,false,process.Id);if(handle==IntPtr.Zero)return Obj("ok",false,"reason","access-unavailable");
                    attachedPid=process.Id;attachedStart=process.StartTime;imageBase=module.BaseAddress.ToInt64();
                }
                float time=Range(imageBase+layout.GameTime,0,200000);
                long manager=Ptr(imageBase+layout.Heroes),list=Ptr(manager+8);int count=Int(manager+16);
                if(count!=10)throw new InvalidDataException("roster-incomplete");
                var players=new List<object>();var unique=new HashSet<string>();
                Dictionary<uint,Dictionary<string,object>> scores=null;try {scores=Scores();}catch { }
                for(int i=0;i<count;i++) {
                    long hero=Ptr(list+i*8);string champion=String(hero+layout.Champion);int side=Read(hero+layout.Team,1)[0];
                    if(!System.Text.RegularExpressions.Regex.IsMatch(champion,"^[A-Za-z0-9]{2,40}$")||(side!=1&&side!=2)||!unique.Add(side+":"+champion))throw new InvalidDataException("roster-invalid");
                    float hp=Range(hero+layout.Health,0,200000),maxHp=Range(hero+layout.MaxHealth,1,200000);
                    float resource=Range(hero+layout.Resource,0,200000),maxResource=Range(hero+layout.MaxResource,0,200000);
                    int level=Int(hero+layout.Level);if(level<1||level>30||hp>maxHp+1||resource>maxResource+1)throw new InvalidDataException("vitals-invalid");
                    var spells=new List<object>();for(int j=0;j<13;j++) {
                        try {spells.Add(Spell(hero,j,time));} catch {spells.Add(Obj("state","unknown"));}
                    }
                    var player=Obj("champion",champion,"networkId",BitConverter.ToUInt32(Read(hero+layout.NetworkId,4),0),"team",side==1?"blue":"red","level",level,"health",hp,"maxHealth",maxHp,"resource",resource,"maxResource",maxResource,
                        "experienceTotal",Range(hero+layout.Experience,0,1000000),"currentGold",Range(hero+layout.CurrentGold,0,1000000),"totalGold",Range(hero+layout.TotalGold,0,1000000),"spells",spells);
                    // A broken optional list must not discard valid health and cooldown samples.
                    try {player["buffs"]=Buffs(hero,time);} catch { }
                    try {player["fullRunes"]=Runes(hero);} catch { }
                    Dictionary<string,object> score;
                    if(scores!=null&&scores.TryGetValue((uint)player["networkId"],out score))player["scores"]=score;
                    try {player["visionScore"]=Range(hero+layout.Vision,0,10000);}catch { }
                    players.Add(player);
                }
                var result=Obj("ok",true,"profile",layout.Profile,"pid",attachedPid,"processSession",attachedStart.ToUniversalTime().Ticks.ToString(),"gameTime",time,"sampledAt",DateTime.UtcNow.ToString("o"),"players",players);
                try {result["neutralObjectives"]=NeutralObjectives(list,time);} catch { }
                try {result["objectiveCounts"]=ObjectiveCounts();} catch { }
                try {result["neutralUnits"]=NeutralUnits();} catch { }
                // Reject a read that straddled a seek or a long frame rebuild.
                float endTime=Range(imageBase+layout.GameTime,0,200000);
                if(endTime<time||endTime-time>2)return Obj("ok",false,"reason","sample-discontinuity");
                result["sampleEndTime"]=endTime;
                return result;
            }
        } catch(InvalidDataException e) {return Obj("ok",false,"reason",e.Message);}
          catch {Dispose();return Obj("ok",false,"reason","read-unavailable");}
    }
}
