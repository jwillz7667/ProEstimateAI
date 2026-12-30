import Foundation

func runReceiptParserTests() {
    let us = AuditReceiptParser.parse(["North Supply", "Receipt #RS-72", "SUBTOTAL $1,250.75", "Tax 100.06", "TOTAL 1350.81"])
    precondition(us.name == "North Supply")
    precondition(us.reference == "RS-72")
    precondition(us.amount == Decimal(125075) / 100)
    let es = AuditReceiptParser.parse(["Ferretería del Sur", "Factura Nº A010", "Total antes de IVA:", "1.230,25"])
    precondition(es.name == "Ferretería del Sur")
    precondition(es.reference == "A010")
    precondition(es.amount == Decimal(123025) / 100)
    precondition(AuditReceiptParser.parse(["PRE-TAX: 15.5"]).amount == Decimal(155) / 10)
    precondition(AuditReceiptParser.parse(["Sub Total", "$ 45.00", "Total $49.00"]).amount == 45)
    precondition(AuditReceiptParser.parse(["Total 100.00", "Tax 5.00"]).amount == nil)
    precondition(AuditReceiptParser.parse(["Subtotal 12.50", "Subtotal 14.20"]).amount == nil)
    precondition(AuditReceiptParser.parse(["Receipt #812", "Invoice #348"]).reference == nil)
    precondition(AuditReceiptParser.parse([" ", "\n "]).isEmpty)
    for text in ["-22.00", "(34.00)", "$0", "4.123", "2,450", "1e6", "44.00 TAX", "10,000,000,000.00"] {
        precondition(AuditReceiptParser.parse(["Subtotal " + text]).amount == nil)
    }
}
