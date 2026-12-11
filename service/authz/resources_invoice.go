package authz

const ResourceInvoice = "invoice"

var (
	InvoiceRead  = Permission{Resource: ResourceInvoice, Action: ActionRead}
	InvoiceWrite = Permission{Resource: ResourceInvoice, Action: ActionWrite}
)

func init() {
	RegisterResource(ResourceDefinition{Resource: ResourceInvoice, LabelKey: "Invoice management", Actions: []ActionDefinition{
		{Action: ActionRead, LabelKey: "View invoice applications", DescriptionKey: "View invoice applications, billing details and attachments.", DefaultRoles: []string{BuiltInRoleAdmin}},
		{Action: ActionWrite, LabelKey: "Process invoice applications", DescriptionKey: "Review applications, upload invoices and adjust invoice allowances.", DefaultRoles: []string{BuiltInRoleAdmin}},
	}})
}
