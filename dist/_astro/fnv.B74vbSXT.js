const s=t=>{const e=1099511628211n,o=(1n<<64n)-1n;let n=14695981039346656037n;for(const c of new TextEncoder().encode(t))n^=BigInt(c),n=n*e&o;return n};export{s as f};
