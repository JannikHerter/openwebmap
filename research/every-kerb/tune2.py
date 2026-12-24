from tune import *
share=sum(f['t']=='>3' for f in F if f['g']=='nat')/sum(f['g']=='nat' for f in F)
print('share of kerbs over 3 cm in the natural mix',round(share,3))
def wrong(p,q): return share*p/(share*p+(1-share)*q)
low=[f for f in F if f['g']=='nat' and f['t']=='low']; hi=[f for f in F if f['t']=='>3']
print('med  max  guard dist | free of low | raised called free | wrong per kerb (95%) | per crossing of two kerbs')
for lm in(.015,.02,.025,.03):
  for mx,gd in((.03,.03),(.03,.05),(.03,9),(.04,.05)):
    for ds in(.5,1.0,3):
        def free(f): return f['ok'] and f['med']<=lm and f['mx']<=mx and f['mn']>=-mx and f['n']>=6 and f['rm']<=.03 and f['guard']<=gd and f['r']['dist']<=ds
        a=sum(map(free,low)); b=sum(map(free,hi)); c=cp(b,len(hi)); q=a/len(low); w=[wrong(x,q) for x in(b/len(hi),*c)]
        print(f"{lm:.3f} {mx:.2f} {gd:<4} {ds:<3} | {q:.0%} | {b}/{len(hi)} | {w[0]:.1%} ({w[1]:.1%}-{w[2]:.1%}) | {1-(1-w[0])**2:.1%} (-{1-(1-w[2])**2:.1%})")
