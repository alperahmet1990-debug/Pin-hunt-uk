-- Published Bulk Image Matcher photos to fix: READ-ONLY (select only).
-- Run in the PRODUCTION SQL editor (or staging, to compare). Changes nothing.
--
-- Lists every published matcher photo the pin still shows (its own
-- bulk-<item>.jpg, not yet replaced by bulk-<item>-crop.jpg) that has one or
-- more of these problems:
--
--   uncropped   cleaned with no pin box and no admin crop, so Pixian kept the
--               seller's backing card, bag or display stand (photos promoted
--               before "Promote carries the pin box", cc17114).
--               -> re-clean cropped, then scripts/bulk-images-recrop.mjs.
--   wide_box    has a pin box, but it covers over 60% of the photo: often the
--               box took in the card or stand. Look before recropping.
--   too_small   the pin is under 480 px across in the original (the new
--               BULK_MIN_PIN_PX check), so it was enlarged over 2x and looks
--               soft. A crop won't fix it: needs a sharper photo.
--
-- recrop.json for bulk-images-recrop.mjs takes item_id as "itemId"; "file" is
-- the re-cleaned JPEG you make for it (cropped, then Pixian).

with published as (
  select
    i.id                                     as item_id,
    i.matched_pinhunt_id                     as pinhunt_id,
    p.title                                  as pin_title,
    b.supplier_name                          as supplier,
    i.original_filename,
    i.width, i.height,
    i.original_path ~ '/cropped-[0-9]+\.jpg$' as admin_cropped,
    i.description -> 'box'                   as box,
    i.published_at,
    p.image_url
  from bulk_image_items i
  join bulk_image_batches b on b.id = i.batch_id
  join pins p on p.pinhunt_id = i.matched_pinhunt_id
  where i.status = 'published'
    -- the pin still shows this item's first published photo
    and p.image_url like ('%/pin-catalogue/' || p.id || '/bulk-' || i.id || '.jpg%')
),
measured as (
  select
    *,
    case when jsonb_typeof(box) = 'array' and jsonb_array_length(box) = 4 then
      ((box ->> 2)::numeric - (box ->> 0)::numeric) * ((box ->> 3)::numeric - (box ->> 1)::numeric)
    end as box_area,
    case
      when admin_cropped or width is null or height is null then null  -- a crop's size isn't stored
      when jsonb_typeof(box) = 'array' and jsonb_array_length(box) = 4 then
        round(greatest(((box ->> 2)::numeric - (box ->> 0)::numeric) * width,
                       ((box ->> 3)::numeric - (box ->> 1)::numeric) * height))
      else greatest(width, height)
    end as pin_px
  from published
)
select
  item_id,
  pinhunt_id,
  pin_title,
  supplier,
  original_filename,
  width, height,
  pin_px,
  round(box_area, 2) as box_area,
  concat_ws(', ',
    case when box_area is null and not admin_cropped then 'uncropped' end,
    case when box_area > 0.6 and not admin_cropped then 'wide_box' end,
    case when pin_px < 480 then 'too_small' end
  ) as problems,
  published_at,
  image_url
from measured
where (box_area is null and not admin_cropped)
   or (box_area > 0.6 and not admin_cropped)
   or pin_px < 480
order by (box_area is null and not admin_cropped) desc, pin_px nulls last, published_at;

-- Totals by problem (run on its own if you only want counts):
-- select problems, count(*) from ( <the query above> ) q group by problems order by count(*) desc;
