import { createClient } from "@supabase/supabase-js";
const url = process.env.SUPABASE_URL;
if (!url.includes("rujmgjtxarolgsbxnjjf")) process.exit(1);
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const c = {}; for (const s of ["uploaded","matching","suggested","unmatched","confirmed","cleaned"]) { const { count } = await db.from("bulk_image_items").select("id",{count:"exact",head:true}).eq("status",s); c[s]=count; } console.log(JSON.stringify(c));
