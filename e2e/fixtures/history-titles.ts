// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Task titles for the seeded history (analytics-seed.ts), 50 per project, so no two Tasks share one.
const lines = (s: string) => s.trim().split('\n').map((l) => l.trim());

export const HISTORY_TITLES: readonly (readonly string[])[] = [
    lines(`Add saved carts for signed-in shoppers
    Paginate the order history API
    Cache product images at the edge
    Search: rank exact title matches first
    Add coupon codes at checkout
    Accessible labels on the checkout form
    Show stock levels on the product page
    Remember the shopper's last delivery address
    Fix the basket count after removing an item
    Group order emails sent within five minutes
    Show delivery dates before payment
    Filter products by colour and size
    Compare up to four products side by side
    Fix the back button after a filtered search
    Add gift wrapping as a basket option
    Load product reviews as the shopper scrolls
    Warn before a saved basket expires
    Let shoppers reorder a past order in one click
    Fix rounding on multi-buy discounts
    Show store pickup slots at checkout
    Recover the basket after signing in
    Move product search to the new index
    Add a size guide to clothing pages
    Rate-limit the login endpoint
    Send back-in-stock emails
    Fix broken images on category pages
    Keep filters when switching to list view
    Add structured data for product pages
    Reduce the home page's first load to 1.5 seconds
    Let support staff view a shopper's basket
    Fix duplicate orders on a slow connection
    Show the total price per unit
    Add a wish list that can be shared
    Translate the checkout into German
    Hide discontinued products from search
    Fix keyboard focus in the basket drawer
    Suggest matching products in the basket
    Add postcode lookup to the address form
    Track abandoned baskets by step
    Fix the sort order on the sale page
    Support product bundles
    Show delivery progress on the order page
    Let shoppers change an order within 30 minutes
    Fix a crash when a category has no products
    Add a printable order summary
    Validate phone numbers by country
    Show recently viewed products
    Import the winter catalogue
    Fix prices flickering when the currency changes
    Add an accessibility statement page`),
    lines(`Retry failed webhook deliveries
    Show tax breakdown on invoices
    Fix currency rounding on refunds
    Export invoices as CSV
    Upgrade the payments SDK
    Migrate billing jobs to the queue worker
    Audit log for refunds
    Prorate plan changes mid-cycle
    Dunning emails for failed renewals
    Support annual plans with monthly invoices
    Reject expired cards before charging
    Add purchase order numbers to invoices
    Fix the invoice number gap after a rollback
    Reconcile payouts with the bank feed
    Let customers download all invoices for a year
    Add VAT number validation
    Show upcoming charges on the billing page
    Stop charging paused subscriptions
    Fix timezone drift in the monthly close
    Split usage charges by team
    Add credit notes
    Speed up the revenue report
    Send receipts to a separate billing email
    Handle disputed payments
    Cap usage charges at the agreed limit
    Fix double refunds from the admin page
    Support bank transfer payments
    Round usage to the nearest minute
    Keep card details out of the logs
    Add a trial that ends without a charge
    Show the exchange rate on foreign invoices
    Fix the tax rate for digital goods in Ireland
    Lock closed accounting periods
    Add discounts that end after three months
    Alert finance when a payout is late
    Let admins resend an invoice
    Fix totals on invoices over 100 lines
    Archive invoices older than seven years
    Add a sandbox mode for partners
    Report monthly recurring revenue by plan
    Validate IBANs as they are typed
    Fix the reminder sent after payment
    Group small charges into one invoice
    Add spending alerts per customer
    Show who approved each refund
    Move tax rates to a versioned table
    Fix the PDF layout for long addresses
    Allow two billing contacts
    Retry card charges at a better hour
    Document the invoice webhook`),
    lines(`Push notifications for shipped orders
    Offline mode for the cart screen
    Biometric login on Android
    Deep links into order details
    Dark theme for the settings screen
    Fix timezone drift in the weekly digest
    Cut cold start time below two seconds
    Scan a barcode to find a product
    Fix the keyboard covering the search box
    Add haptic feedback to the basket button
    Support large text sizes on every screen
    Refresh the order list by pulling down
    Fix a crash when the camera is refused
    Show a map for store pickup
    Keep people signed in after an update
    Add home screen shortcuts
    Share a product to other apps
    Fix images stretching on tablets
    Ask for a review after the third order
    Add a widget for delivery progress
    Reduce the download size by a third
    Fix the badge count after reading a message
    Support landscape on tablets
    Save drafts of returns
    Add voice search
    Fix scrolling in the size picker
    Show a banner when the app is offline
    Track screen load times
    Move to the new navigation library
    Fix notifications opening the wrong order
    Pay with a saved card
    Add a guest checkout
    Translate the app into Spanish
    Fix the loading spinner that never ends
    Show price drops on the wish list
    Let people choose which alerts they get
    Add screen reader labels to the tab bar
    Fix date formats for US customers
    Upload a photo with a return
    Warm up the product cache on Wi-Fi
    Add a help chat
    Fix the login loop after a password reset
    Show loyalty points on the home screen
    Support foldable phones
    Remove the old analytics library
    Fix battery drain from location updates
    Add a quick view for products
    Restore the basket after a crash
    Show delivery photos
    Add an in-app update prompt`),
];

export const SUB_TASK_TITLES = [
    'Write the data change and its migration', 'Build the API endpoint', 'Build the screen', '[QA] Test the main path and the edge cases',
    '[DOC] Update the guide', 'Handle errors and retries', 'Add the settings switch', '[QA] Test on a phone',
] as const;
export const SUB_TASK_AREAS = ['product page', 'search', 'basket', 'checkout'] as const;
