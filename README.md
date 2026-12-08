# [Sabah Bus Route Chart](https://amasraff.github.io/sabah-bus-routes/)
Currently there are no known public bus transit route created or made to public.

## Current problem
There are no known routes where the bus driver will take except by asking them directly or others who often commute by them. Even with that, the information are still quite vague. As of now, Google Maps doesn't support "transit" feature in this city, hence leaving the current public transit in the shadows. There are bus stops being erected, however that doesn't mean there will be any bus that will take the route to there.

## Aim
To create public bus transit map chart to assist anyone who are planning to commute via these bus transits. By just using google map links.

## Bus Transit Routes?
Their specific routes and destination are then designated with number paired with a letter. E.G [16A] that goes to Tanjung Aru area/region.

## Contributing
Go to issue section and add new issue to add new route or update existing route there. Do refer to the contributing.md file on how to generate the route link.

## Limitation
This will consume time and money in order to observe record and memorise the route that they will take reliably. Of course, the drivers can be asked on which route they will take by showing them the map and let them show us the route that they take. Some of the routes will undef/incomplete to indicate that the route are not confirmed yet. I wanted to make localisation simple without data redundancy especially on the google map link part for easier data maintenance and sanitization, but I'm very bad with json + javascript. If you're keen on changing it to make it better and efficient, feel free to do so.

## Share this site
Scan the QR code to open [Sabah Bus Routes](https://amasraff.github.io/sabah-bus-routes/).

<img src="assets/site-qr.png" alt="QR code for the Sabah Bus Routes site" width="220">

# License
Free for non-commercial use, with credit. Road and map data comes from OpenStreetMap contributors (ODbL).

# Acceptable Use
I prohibit the use of any data found in this repo/site to take advantage, extort, or bring any harm to the well-being of the users as well as the public bus drivers. This small project are meant to help anyone who wanted to commute via public buses.

# Privacy Policy
This site has no user accounts, and the project's own page code does not use analytics or cookies, save data in your browser, or ask for your location.

The site relies on outside services, which receive technical information such as your IP address:
- GitHub Pages (website hosting)
- unpkg (loads the Leaflet map library)
- OpenStreetMap (map images, which also reflect the area you view)

Links to Google Maps and GitHub take you to those services. Their own privacy policies apply. Anything you submit through GitHub issues or pull requests is public.

Donations are optional and are made through your own banking app by scanning a QR code. The site does not process payments or collect any payment details; your bank's own privacy policy applies.

# Support
This guide, including its GPX files, is free to use. If you find the idea helpful, you can optionally support the project and its effort to make local bus routes easier to find. Donations do not pay bus drivers or operators.

Open the site and tap **Support this project** in the footer to see the donation QR code.

# FAQ

## Aren't they supposed to be centralised?
No, The public bus transit in Kota Kinabalu (KK) are clustered, meaning that almost each one of the bus drivers are independent to one another. The chart of their routes are not maintained even by the city hall I don't think.

## Fares
They're generally a minimum of MYR2.00 upon boarding and it will increase on farther destination. Just ask the driver how much the fares by stating where you boarded the bus. Don't worry, they won't scam you.

## Schedule
Generally they don't have any departure schedule, some of the busses may take longer while some take shorter time to depart. It will be stated on each destination's note/condition.

## Why there are 2 routes?
Inbound and Outbound will have slight deviation to their routes due to how the roads are laid out

## `undef` and `partial`?
`undef` means the the data/information are unknown. Set as undef if the data is only obtained once. 
`partial` means the data gathered for at least multiple times, at least twice, usually the case of their end to end routes.

# Disclaimer
This project was built with heavy help from AI, including its code and data structure. AI-assisted work may contain mistakes.

Routes are community-maintained and unofficial. A map or GPX line does not confirm that a route is accurate, and some paths may be predicted. Check the route's status and confirm with the driver before boarding.
