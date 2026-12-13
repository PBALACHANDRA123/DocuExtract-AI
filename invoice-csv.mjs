export function toCSV(invoice){
 const encode=v=>{
   let value=String(v);
   if(/^[\s]*[=+@-]/.test(value))value="'"+value;
   return '"'+value.replaceAll('"','""')+'"';
 };
 const rows=[['Invoice','Date','Currency','Item','Quantity','Unit cents','Line cents']];
 for(const item of invoice.items){
   rows.push([invoice.invoice,invoice.date,invoice.currency,item.name,item.quantity,item.unit_cents,
     String(BigInt(item.quantity)*BigInt(item.unit_cents))]);
 }
 return rows.map(row=>row.map(encode).join(',')).join('\r\n');
}
