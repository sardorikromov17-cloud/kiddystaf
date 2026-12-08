-- =====================================================================
-- Boshlang'ich do'kon narxlari (bir marta, birinchi iBox sinxronidan KEYIN).
-- Hozir do'konda turgan tovarlarga narx qo'yadi: so'm prays + 40%, 1000 ga yaxlitlab.
-- Narxi allaqachon qo'yilgan tovarlarga TEGMAYDI.
-- Ustama va yaxlitlash pos_settings jadvalidan olinadi (markup_percent, price_rounding).
-- =====================================================================
insert into store_prices (product_id, filial_id, price)
select p.id, f.id,
       ceil(p.cost_price * (1 + (select (value #>> '{}')::numeric from pos_settings where key = 'markup_percent') / 100)
            / (select (value #>> '{}')::numeric from pos_settings where key = 'price_rounding'))
       * (select (value #>> '{}')::numeric from pos_settings where key = 'price_rounding')
from products p cross join filials f
where p.cost_price is not null and p.active
on conflict (product_id, filial_id) do nothing;

-- Natija: har filialda nechta tovarga narx qo'yildi
select f.name, count(sp.*) as narxli_tovarlar
from filials f left join store_prices sp on sp.filial_id = f.id
group by f.name;
