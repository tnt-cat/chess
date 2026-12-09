//! Standard chess. Squares are numbered a1=0 through h8=63.
//! Positive pieces are white. The mailbox and occupancy masks are updated together.
use std::fmt;
const P:i8=1; const N:i8=2; const B:i8=3; const R:i8=4; const Q:i8=5; const K:i8=6;
const VALUE:[i32;7]=[0,100,320,335,500,900,0];
const KNIGHT:[(i8,i8);8]=[(1,2),(2,1),(2,-1),(1,-2),(-1,-2),(-2,-1),(-2,1),(-1,2)];
const DIR:[(i8,i8);8]=[(1,0),(-1,0),(0,1),(0,-1),(1,1),(-1,1),(1,-1),(-1,-1)];
fn step(s:u8,dx:i8,dy:i8)->Option<u8>{
    let (x,y)=((s%8) as i8+dx,(s/8) as i8+dy);
    if (0..8).contains(&x)&&(0..8).contains(&y){Some((8*y+x) as u8)}else{None}
}
fn name(s:u8)->String{format!("{}{}",(b'a'+s%8) as char,1+s/8)}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Move{from:u8,to:u8,promo:i8}
impl fmt::Display for Move{
    fn fmt(&self,f:&mut fmt::Formatter<'_>)->fmt::Result{
        write!(f,"{}{}{}",name(self.from),name(self.to),match self.promo{N=>"n",B=>"b",R=>"r",Q=>"q",_=>""})
    }
}
#[derive(Clone)]
pub struct Position{
    squares:[i8;64], occupied:[u64;2], kings:[u8;2], side:i8, castle:u8, ep:Option<u8>, half:u16
}
impl Default for Position{
    fn default()->Self{Self::from_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1").unwrap()}
}
fn color(side:i8)->usize{usize::from(side<0)}
fn mix(mut x:u64)->u64{
    x=x.wrapping_add(0x9e3779b97f4a7c15);
    x=(x^(x>>30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x=(x^(x>>27)).wrapping_mul(0x94d049bb133111eb);
    x^(x>>31)
}
fn rights(s:u8)->u8{match s{0=>2,7=>1,4=>3,56=>8,63=>4,60=>12,_=>0}}
impl Position{
    fn get(&self,s:u8)->i8{self.squares[s as usize]}
    fn put(&mut self,s:u8,p:i8){
        let mask=1u64<<s;
        self.occupied[0]&=!mask;self.occupied[1]&=!mask;
        self.squares[s as usize]=p;
        if p!=0{self.occupied[color(p)]|=mask;}
        if p.abs()==K{self.kings[color(p)]=s;}
    }
    pub fn white(&self)->bool{self.side==1}
    pub fn halfmove(&self)->u16{self.half}
    pub fn from_fen(fen:&str)->Result<Self,String>{
        let f:Vec<_>=fen.split_whitespace().collect();
        if f.len()!=6{return Err("FEN fields".into())}
        let side=match f[1]{"w"=>1,"b"=>-1,_=>return Err("side".into())};
        let mut b=Self{squares:[0;64],occupied:[0;2],kings:[0;2],side,castle:0,ep:None,
            half:f[4].parse().map_err(|_|"halfmove")?};
        if f[5].parse::<u32>().unwrap_or(0)==0{return Err("move number".into())}
        let ranks:Vec<_>=f[0].split('/').collect();
        if ranks.len()!=8{return Err("ranks".into())}
        let mut kings=[0,0];
        for (rank,row) in ranks.iter().rev().enumerate(){
            let mut file=0usize;
            for c in row.chars(){
                if ('1'..='8').contains(&c){file+=c as usize-'0' as usize;continue}
                if file>=8{return Err("file".into())}
                let kind=" pnbrqk".find(c.to_ascii_lowercase()).ok_or("piece")? as i8;
                let p=if c.is_ascii_uppercase(){kind}else{-kind};
                if kind==P&&(rank==0||rank==7){return Err("pawn rank".into())}
                if kind==K{kings[color(p)]+=1}
                b.put((rank*8+file) as u8,p);file+=1;
            }
            if file!=8{return Err("rank width".into())}
        }
        if kings!=[1,1]{return Err("kings".into())}
        if f[2]!="-"{
            for c in f[2].chars(){
                let flag=1u8<<"KQkq".find(c).ok_or("castling")?;
                if b.castle&flag!=0{return Err("duplicate castling".into())}
                b.castle|=flag;
            }
        }
        if f[3]!="-"{
            let s=(0u8..64).find(|&s|name(s)==f[3]).ok_or("ep")?;
            if s/8!=(if side==1{5}else{2})||b.get(s)!=0||b.get(step(s,0,-side).unwrap())!=-side*P{return Err("ep position".into())}
            b.ep=Some(s);
        }
        if b.attacked(b.kings[color(-side)],side){return Err("opponent king in check".into())}
        Ok(b)
    }
    fn attacked(&self,s:u8,by:i8)->bool{
        for dx in [-1,1]{if step(s,dx,-by).is_some_and(|t|self.get(t)==by*P){return true}}
        for (x,y) in KNIGHT{if step(s,x,y).is_some_and(|t|self.get(t)==by*N){return true}}
        for (i,(x,y)) in DIR.into_iter().enumerate(){
            let mut t=s;
            while let Some(u)=step(t,x,y){
                let p=self.get(u)*by;
                if p!=0{
                    if p==Q||p==(if i<4{R}else{B})||(p==K&&t==s){return true}
                    break
                }
                t=u;
            }
        }
        false
    }
    pub fn in_check(&self)->bool{self.attacked(self.kings[color(self.side)],-self.side)}
    fn pseudo(&self)->Vec<Move>{
        let mut out=Vec::with_capacity(48);
        let side=self.side;
        let mut bits=self.occupied[color(side)];
        while bits!=0{
            let from=bits.trailing_zeros() as u8;bits&=bits-1;
            let kind=self.get(from).abs();
            let mut add=|to:u8|{
                if kind==P&&(to/8==0||to/8==7){
                    for promo in [Q,R,B,N]{out.push(Move{from,to,promo})}
                }else{out.push(Move{from,to,promo:0})}
            };
            if kind==P{
                if let Some(t)=step(from,0,side){
                    if self.get(t)==0{
                        add(t);
                        if from/8==(if side==1{1}else{6}){
                            let u=step(t,0,side).unwrap();
                            if self.get(u)==0{add(u)}
                        }
                    }
                }
                for dx in [-1,1]{
                    if let Some(t)=step(from,dx,side){
                        if self.get(t)*side<0||self.ep==Some(t){add(t)}
                    }
                }
                continue
            }
            if kind==N{
                for (x,y) in KNIGHT{if let Some(t)=step(from,x,y){if self.get(t)*side<=0{add(t)}}}
                continue
            }
            for (i,(x,y)) in DIR.into_iter().enumerate(){
                if (kind==R&&i>=4)||(kind==B&&i<4){continue}
                let mut t=from;
                while let Some(u)=step(t,x,y){
                    let p=self.get(u)*side;
                    if p<=0{add(u)}
                    if p!=0||kind==K{break}
                    t=u;
                }
            }
            let base=if side==1{0}else{56};
            if kind==K&&from==base+4&&self.castle&rights(from)!=0&&!self.in_check(){
                for (rook,through,to) in [(base+7,base+5,base+6),(base,base+3,base+2)]{
                    if self.castle&rights(rook)==0||self.get(rook)!=side*R||self.get(through)!=0||self.get(to)!=0{continue}
                    if rook==base&&self.get(base+1)!=0{continue}
                    if !self.attacked(through,-side){add(to)}
                }
            }
        }
        out
    }
    pub fn moves(&self)->Vec<Move>{
        let mut moves=self.pseudo();
        moves.retain(|&m|{
            let next=self.play(m);
            !next.attacked(next.kings[color(self.side)],-self.side)
        });
        moves
    }
    pub fn play(&self,m:Move)->Self{
        let mut b=self.clone();
        let p=self.get(m.from);
        b.ep=None;b.castle&=!(rights(m.from)|rights(m.to));
        b.half=if p.abs()==P||self.get(m.to)!=0{0}else{self.half.saturating_add(1)};
        b.put(m.from,0);b.put(m.to,if m.promo==0{p}else{self.side*m.promo});
        if p.abs()==P{
            if self.ep==Some(m.to){b.put(step(m.to,0,-self.side).unwrap(),0)}
            if m.from.abs_diff(m.to)==16{b.ep=Some((m.from+m.to)/2)}
        }
        if p.abs()==K&&m.from.abs_diff(m.to)==2{
            let rook=if m.to>m.from{m.from+3}else{m.from-4};
            b.put(rook,0);b.put((m.from+m.to)/2,self.side*R);
        }
        b.side = -self.side;b
    }
    pub fn key(&self)->u64{
        let mut h=mix(1000+self.castle as u64)^mix(1100+color(self.side) as u64);
        for (i,&p) in self.squares.iter().enumerate(){
            if p!=0{h^=mix((p+6) as u64*64+i as u64)}
        }
        if let Some(ep)=self.ep{
            if self.moves().iter().any(|m|m.to==ep&&self.get(m.from).abs()==P){h^=mix(1200+ep as u64)}
        }
        h
    }
    pub fn tactical(&self,m:Move)->bool{
        m.promo!=0||self.get(m.to)!=0||(self.get(m.from).abs()==P&&self.ep==Some(m.to))
    }
    pub fn priority(&self,m:Move)->i32{
        if !self.tactical(m){return 0}
        let victim=self.get(m.to).unsigned_abs() as usize;
        10000+VALUE[victim]*10+VALUE[m.promo as usize]-VALUE[self.get(m.from).unsigned_abs() as usize]
    }
    pub fn insufficient(&self)->bool{
        let (mut knights,mut bishops,mut shades)=(0,0,0);
        for (i,&p) in self.squares.iter().enumerate(){
            match p.abs(){
                P|R|Q=>return false,N=>knights+=1,
                B=>{bishops+=1;shades|=1<<((i+i/8)%2)},_=>{}
            }
        }
        knights+bishops<=1||(knights==0&&shades!=3)
    }
    pub fn evaluate(&self)->i32{
        let mut score=0;
        let mut pawns=[[0i32;10];2];
        for s in 0u8..64{
            let p=self.get(s);
            if p==0{continue}
            let sign=p.signum();
            let f=i32::from(s%8);
            let r=i32::from(if sign==1{s/8}else{7-s/8});
            let center=14-(2*f-7).abs()-(2*r-7).abs();
            let mut value=VALUE[p.unsigned_abs() as usize];
            match p.abs(){
                P=>{pawns[color(sign)][f as usize+1]+=1;value+=6*r+2*center}
                N|B=>value+=4*center,
                R if r==6=>value+=18,
                K=>{
                    if r==0&&(f==6||f==2){value+=25}
                    for dx in -1..=1{if step(s,dx,sign).is_some_and(|t|self.get(t)==sign*P){value+=9}}
                }
                _=>{}
            }
            if p.abs()==N{
                for (x,y) in KNIGHT{if step(s,x,y).is_some_and(|t|self.get(t)*sign<=0){value+=3}}
            }
            if matches!(p.abs(),B|R|Q){
                for (i,(x,y)) in DIR.into_iter().enumerate(){
                    if (p.abs()==R&&i>=4)||(p.abs()==B&&i<4){continue}
                    let mut t=s;
                    while let Some(u)=step(t,x,y){
                        if self.get(u)*sign<=0{value+=2}
                        if self.get(u)!=0{break}
                        t=u;
                    }
                }
            }
            score+=value*i32::from(sign);
        }
        for (c,files) in pawns.iter().enumerate(){
            for i in 1..=8{
                let isolated=files[i-1]==0&&files[i+1]==0;
                let penalty=15*(files[i]-1).max(0)+if isolated{12*files[i]}else{0};
                score+=if c==0{-penalty}else{penalty};
            }
        }
        score*i32::from(self.side)
    }
}
