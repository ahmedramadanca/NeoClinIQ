export const canUseWebsitePharmacist=(state:any)=>['executive','ultra','ultimate'].includes(state?.tier)&&state?.capabilities?.si===true;
