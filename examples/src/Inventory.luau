--!strict
export type Item = { id: string, stack: number }

local Inventory = {}

function Inventory.add(items: { Item }, item: Item): { Item }
	table.insert(items, item)
	return items
end

return Inventory
